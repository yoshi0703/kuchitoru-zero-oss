# Community Quick Start

[日本語](quick-start.md) · [README](../README.en.md)

## Try the synthetic demo without keys

If you already have a Community build that includes this demo, open its landing page and select **Try the synthetic demo**. You can also run just the static page from the repository root. With Python 3 installed, run:

```bash
python3 -m http.server 4174 --bind 127.0.0.1 --directory public/demo
```

Open <http://127.0.0.1:4174/index.html?lang=en>. Select **日本語** at any time or open the same URL with `?lang=ja`. In the Community application, the landing link opens `/demo/index.html` in the landing page’s language.

1. Choose a visit frequency and rating for the fictional café.
2. Preview the preset review draft, optionally switch to the shorter wording, then choose **Finish without posting**.
3. Check the latest sample response in the history. **Reset demo** or a reload clears it.

The page uses its own HTML, CSS, and JavaScript. It needs no account, API key, or database. It loads only the demo’s static assets and blocks API connections and form submissions through its content security policy. It accepts preset choices only and keeps the latest sample response in page memory. It illustrates the survey, draft review, and history workflow. It does not scan a QR code, generate text with AI, simulate provider connections, or publish a review.

A browser with a service worker from an older Community build may briefly show the older app shell until its service worker updates. The standalone command above is independent of the app’s service worker when used on a fresh origin.

![English synthetic demo showing the sample survey form](images/synthetic-demo-en.png)

## Run the full Community application locally

Use the [development instructions](../README.en.md#development) for the full application with local Supabase, or follow the [Docker](self-hosting.en.md) or [Supabase Cloud](supabase-cloud.en.md) guides for a self-hosted installation. QR survey intake, response history, and exports can run without an AI provider. Actual AI-generated review text uses the store’s configured provider key. Set up integrations separately according to the installation guide.
