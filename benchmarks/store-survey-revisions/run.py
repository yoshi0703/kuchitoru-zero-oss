#!/usr/bin/env python3
"""Run the Community survey-revision RPC against disposable PostgreSQL 17."""

import argparse
from collections import Counter
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import re
import signal
import subprocess
import sys
import tempfile
import time
from uuid import uuid4

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
SIZES = (100, 1_000, 10_000)
CLIENTS = 8
JOBS = 2
WARMUP_PER_CLIENT = 250
ATTEMPTS_PER_CLIENT = 2_500
SEEDS = (43001, 43002, 43003)
SOCKET = "/bench/socket"
APP = "p2-bench-pgbench"
DOCKER_SOCKET = "unix:///var/run/docker.sock"
# Pass no application, Docker, cloud, or libpq settings from the caller.
ENV = {
    "PATH": os.defpath + ":/usr/local/bin:" + os.environ.get("PATH", ""),
    "LC_ALL": "C",
    "TZ": "UTC",
}


class DependencyUnavailable(RuntimeError):
    pass


def command(*args, stdin=None, check=True, timeout=180):
    result = subprocess.run(args, input=stdin, text=True, encoding="utf-8",
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            cwd=REPO, env=ENV, timeout=timeout)
    if check and result.returncode:
        raise RuntimeError(f"{args[0]} exited {result.returncode}\n{result.stderr.strip()}")
    return result


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def summarize(log, pgbench_output, exit_code):
    per_client = Counter()
    errors = Counter()
    successful_us = []
    for line in log.splitlines():
        client, _, duration, *_ = line.split()
        per_client[int(client)] += 1
        if duration.isdecimal():
            successful_us.append(int(duration))
        else:
            errors[duration] += 1

    successful_us.sort()
    sample_size = len(successful_us)
    expected = CLIENTS * ATTEMPTS_PER_CLIENT
    observed = per_client.total()
    processed = re.search(r"number of transactions actually processed:\s*(\d+)",
                          pgbench_output)
    reported_clients = re.search(r"number of clients:\s*(\d+)", pgbench_output)
    processed_count = int(processed[1]) if processed else None
    client_count = int(reported_clients[1]) if reported_clients else None
    valid = (
        exit_code == 0 and client_count == CLIENTS and processed_count == expected
        and per_client == Counter({client: ATTEMPTS_PER_CLIENT for client in range(CLIENTS)})
        and sample_size == expected
    )
    return {
        "valid": valid,
        "configured_clients": CLIENTS,
        "pgbench_reported_clients": client_count,
        "clients_observed_in_log": len(per_client),
        "attempts_by_client": dict(per_client),
        "expected_attempts": expected,
        "logged_attempts": observed,
        "unlogged_planned_attempts": sum(
            max(0, ATTEMPTS_PER_CLIENT - per_client[client]) for client in range(CLIENTS)
        ),
        "pgbench_reported_processed": processed_count,
        "logged_errors": errors.total(),
        "logged_error_types": dict(errors),
        "pgbench_exit_code": exit_code,
        "successful_latency_sample_size": sample_size,
        "latency_ms": {
            f"p{p}": successful_us[(p * sample_size + 99) // 100 - 1] / 1000
            if sample_size else None
            for p in (50, 95, 99)
        },
    }


def counter_delta(before, after):
    delta = {
        group: {
            name: {counter: value - before[group][name][counter]
                   for counter, value in counters.items()}
            for name, counters in relations.items()
        }
        for group, relations in after.items()
    }
    if any(value < 0 for relations in delta.values() for counters in relations.values()
           for value in counters.values()):
        raise RuntimeError("A PostgreSQL statistics counter reset during a trial.")
    return delta


class Benchmark:
    def __init__(self, config, output, details):
        self.docker_args = ("docker", "--host", DOCKER_SOCKET, "--config", config)
        self.container = f"p2-bench-{uuid4().hex}"
        self.output = output
        self.details = details

    def docker(self, *args, **kwargs):
        return command(*self.docker_args, *args, **kwargs)

    def inside(self, *args, **kwargs):
        return self.docker("exec", "-i", "--user", "postgres", self.container,
                           *args, **kwargs)

    def psql(self, database, sql, *, role="postgres", variables=()):
        return self.inside("psql", "-XqAt", "-v", "ON_ERROR_STOP=1", *variables,
                           "-h", SOCKET, "-U", role, "-d", database, "-f", "-",
                           stdin=sql).stdout.strip()

    def pgbench(self, database, stores, transactions, seed, *options):
        return self.inside(
            "env", f"PGAPPNAME={APP}", "PGOPTIONS=-c statement_timeout=10000",
            "pgbench", "-h", SOCKET, "-U", "service_role", "-n", "-M", "simple",
            "-c", str(CLIENTS), "-j", str(JOBS), "-t", str(transactions),
            "--max-tries=1", f"--random-seed={seed}", "-D", f"store_count={stores}",
            "-f", "/bench/workload.sql", *options, database, check=False,
        )

    def flush_stats(self, database):
        # Backends flush cumulative counters at disconnect. Wait for their exits
        # before taking a fresh snapshot from a separate session.
        for _ in range(50):
            if self.psql(database, f"""
                SELECT count(*) FROM pg_stat_activity
                WHERE datname = current_database() AND application_name = '{APP}';
            """) == "0":
                return
            time.sleep(0.1)
        raise RuntimeError("pgbench sessions did not exit after the trial.")

    def seed(self, database, stores, migrations):
        self.psql("postgres", f"CREATE DATABASE {database} TEMPLATE template1;")
        for migration in migrations:
            self.psql(database, migration.read_text(encoding="utf-8"))
        self.psql(database, (HERE / "seed.sql").read_text(encoding="utf-8"),
                  variables=("-v", f"store_count={stores}"))
        counts = self.psql(database, """
            SELECT (SELECT count(*) FROM api.stores),
                   (SELECT count(*) FROM private.store_survey_revisions),
                   (SELECT count(*) FROM auth.users);
        """)
        if counts != f"{stores}|{stores * 5}|{stores}":
            raise RuntimeError(f"Unexpected fixture counts for {stores} stores: {counts}")
        check = json.loads(self.psql(database, """
            SELECT jsonb_build_object(
                'owner', api.internal_get_owner_survey_revisions_v2(
                    md5('p2-owner-1')::uuid, md5('p2-store-1')::uuid),
                'other_owner', api.internal_get_owner_survey_revisions_v2(
                    md5('p2-owner-2')::uuid, md5('p2-store-1')::uuid),
                'missing_store', api.internal_get_owner_survey_revisions_v2(
                    md5('p2-owner-1')::uuid, md5('p2-missing')::uuid));
        """, role="service_role"))
        expected = [(revision, revision, "Synthetic store 1") for revision in range(1, 6)]
        actual = [(row["revision"], row["config"]["revision"], row["config"]["title"])
                  for row in check["owner"]]
        if actual != expected or check["other_owner"] != [] or check["missing_store"] != []:
            raise RuntimeError(f"Unexpected RPC response for {stores} stores.")

    def trial(self, database, stores, repeat, seed):
        name = f"{stores}-stores-run-{repeat}"
        prefix = f"/bench/{name}"
        metrics = (HERE / "metrics.sql").read_text(encoding="utf-8")
        warmed_rows = self.psql(database, f"""
            SELECT sum(jsonb_array_length(api.internal_get_owner_survey_revisions_v2(
                md5('p2-owner-' || n)::uuid, md5('p2-store-' || n)::uuid)))
            FROM generate_series(1, {stores}) AS stores(n);
        """, role="service_role")
        if warmed_rows != str(stores * 5):
            raise RuntimeError(f"Unexpected revision count while warming {name}.")
        warmup = self.pgbench(database, stores, WARMUP_PER_CLIENT, seed + 10_000)
        if warmup.returncode or not re.search(
                rf"number of transactions actually processed:\s*{CLIENTS * WARMUP_PER_CLIENT}\b",
                warmup.stdout):
            raise RuntimeError(f"Warm-up failed for {name}\n{warmup.stdout}\n{warmup.stderr}")
        self.flush_stats(database)
        before = json.loads(self.psql(database, metrics))
        run = self.pgbench(database, stores, ATTEMPTS_PER_CLIENT, seed,
                          "-l", f"--log-prefix={prefix}")
        (self.output / f"{name}.txt").write_text(run.stdout + run.stderr, encoding="utf-8")
        raw = self.inside("sh", "-c", """
            for file in "$1".*; do
                if [ -f "$file" ]; then cat "$file" || exit; fi
            done
        """, "sh", prefix).stdout
        (self.output / f"{name}.log").write_text(raw, encoding="utf-8")
        result = summarize(raw, run.stdout, run.returncode)
        result.update(store_count=stores, repetition=repeat, pgbench_seed=seed,
                      pgbench_threads=JOBS, warmup_attempts=CLIENTS * WARMUP_PER_CLIENT)
        # Save the latency and error counts even if the later metrics collection fails.
        write_json(self.output / f"{name}.json", result)
        self.flush_stats(database)
        after = json.loads(self.psql(database, metrics))
        result["postgresql_counter_delta"] = counter_delta(before, after)
        write_json(self.output / f"{name}.json", result)
        print(f"{name}: {result['latency_ms']} ms, "
              f"{result['logged_errors']} logged errors, "
              f"{result['unlogged_planned_attempts']} unlogged attempts", flush=True)
        return result["valid"]

    def run(self, image):
        if not Path("/var/run/docker.sock").is_socket():
            raise DependencyUnavailable("Local Docker Unix socket /var/run/docker.sock is missing.")
        daemon = self.docker("info", "--format", "{{json .ServerVersion}}", check=False)
        if daemon.returncode:
            raise DependencyUnavailable(f"Local Docker daemon is unavailable: {daemon.stderr.strip()}")
        self.details["docker_server_version"] = json.loads(daemon.stdout)
        inspect = self.docker("image", "inspect", "--format", "{{.Id}}", image, check=False)
        if inspect.returncode:
            raise DependencyUnavailable(
                f"Required local PostgreSQL 17 image {image!r} cannot be inspected. "
                f"The benchmark does not pull images. {inspect.stderr.strip()}"
            )
        image_id = self.details["image_id"] = inspect.stdout.strip()
        self.details["image_ref"] = image
        migrations = sorted((REPO / "supabase" / "migrations").glob("*.sql"))
        if not migrations:
            raise RuntimeError("No Community migrations found.")
        self.details["migration_sha256"] = {
            migration.name: sha256(migration.read_bytes()).hexdigest()
            for migration in migrations
        }
        try:
            self.docker(
                "run", "--detach", "--rm", "--name", self.container, "--pull=never",
                "--network=none", "--cpus=2", "--memory=2g",
                "--tmpfs", "/bench:rw,size=1g,mode=1777", "--user", "postgres",
                "--entrypoint", "sh", image_id, "-ec", """
                    mkdir /bench/socket
                    initdb -D /bench/data --auth=trust --no-locale --encoding=UTF8
                    exec postgres -D /bench/data -k /bench/socket \
                        -c listen_addresses= -c timezone=UTC \
                        -c shared_buffers=128MB -c autovacuum=off
                """,
            )
            for _ in range(60):
                if self.inside("pg_isready", "-h", SOCKET, "-U", "postgres",
                               check=False).returncode == 0:
                    break
                time.sleep(0.5)
            else:
                logs = self.docker("logs", self.container, check=False)
                raise RuntimeError(f"PostgreSQL did not start.\n{logs.stdout}\n{logs.stderr}")

            self.details["postgresql"] = self.psql("postgres", "SELECT version();")
            self.details["pgbench"] = self.inside("pgbench", "--version").stdout.strip()
            server_version = int(self.psql("postgres", "SHOW server_version_num;"))
            if server_version // 10_000 != 17 or not re.match(
                    r"pgbench \(PostgreSQL\) 17\b", self.details["pgbench"]):
                raise RuntimeError("The benchmark requires PostgreSQL 17 and pgbench 17.")
            self.psql("template1", (HERE / "bootstrap.sql").read_text(encoding="utf-8"))
            self.inside("sh", "-c", "cat > /bench/workload.sql",
                        stdin=(HERE / "workload.sql").read_text(encoding="utf-8"))
            for stores in SIZES:
                print(f"Seeding {stores} synthetic stores", flush=True)
                self.seed(f"bench_{stores}", stores, migrations)
            valid = True
            for i, seed in enumerate(SEEDS):
                for stores in SIZES[i:] + SIZES[:i]:
                    valid &= self.trial(f"bench_{stores}", stores, i + 1, seed)
            return valid
        finally:
            cleanup = self.docker("rm", "--force", "--volumes", self.container, check=False)
            if cleanup.returncode and "No such container" not in cleanup.stderr:
                self.details["cleanup_error"] = (
                    f"Local container cleanup failed for {self.container}: {cleanup.stderr.strip()}"
                )
                print(self.details["cleanup_error"], file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", default="postgres:17.10-bookworm",
                        help="PostgreSQL 17 image already loaded in the local Docker daemon")
    parser.add_argument("--output", type=Path, required=True,
                        help="new directory for the benchmark artifacts")
    args = parser.parse_args()
    args.output.mkdir()
    details = {
        "started_at_utc": datetime.now(timezone.utc).isoformat(),
        "git_head": command("git", "rev-parse", "HEAD").stdout.strip(),
        "worktree_clean": not command("git", "status", "--porcelain").stdout.strip(),
        "benchmark_sha256": {path.name: sha256(path.read_bytes()).hexdigest()
                             for path in sorted(HERE.glob("*")) if path.is_file()},
        "python_version": platform.python_version(),
        "vm_kernel": platform.release(),
        "vm_architecture": platform.machine(),
        "vm_cpus_in_affinity": len(os.sched_getaffinity(0)),
        "container_cpu_limit": 2,
        "container_memory_limit_bytes": 2 * 1024**3,
        "container_tmpfs_limit_bytes": 1024**3,
        "requested_image": args.image,
        "store_counts": SIZES,
        "revisions_per_store": 5,
        "pgbench_clients": CLIENTS,
        "pgbench_threads": JOBS,
        "attempts_per_client": ATTEMPTS_PER_CLIENT,
        "warmup_per_client": WARMUP_PER_CLIENT,
        "repetition_seeds": SEEDS,
    }
    try:
        try:
            cli = command("docker", "--version", check=False)
        except FileNotFoundError as error:
            raise DependencyUnavailable("Docker CLI executable is unavailable.") from error
        if cli.returncode:
            raise DependencyUnavailable("Docker CLI is unavailable.")
        with tempfile.TemporaryDirectory(prefix="p2-bench-docker-") as config:
            details["status"] = "completed" if Benchmark(config, args.output, details).run(
                args.image) else "invalid_trials"
    except DependencyUnavailable as error:
        details.update(status="blocked", error=str(error))
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired, KeyboardInterrupt) as error:
        details.update(status="failed", error=str(error) or "Interrupted")
    finally:
        details["finished_at_utc"] = datetime.now(timezone.utc).isoformat()
        write_json(args.output / "run.json", details)

    if "error" in details:
        print(details["error"], file=sys.stderr)
    return 0 if details.get("status") == "completed" and "cleanup_error" not in details else 1


def interrupt(_signal, _frame):
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupt)
    sys.exit(main())
