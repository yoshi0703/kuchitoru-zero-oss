import { lazy, Suspense } from 'react'
import { LoadingState } from '../../shared/ui/ui'
import { useI18n } from '../../shared/i18n'
import { MeoWorkspacePageFrame } from './MeoWorkspacePageFrame'
import { MeoWorkspaceSection } from './components'

const ReviewInboxWorkspacePage = /* @__PURE__ */ lazy(() => import('./P0WorkspacePages').then((module) => ({ default: module.ReviewInboxWorkspacePage })))
const PostWorkspacePage = /* @__PURE__ */ lazy(() => import('./P0WorkspacePages').then((module) => ({ default: module.PostWorkspacePage })))
const PerformanceWorkspacePage = /* @__PURE__ */ lazy(() => import('./P0WorkspacePages').then((module) => ({ default: module.PerformanceWorkspacePage })))
const AioWorkspacePage = /* @__PURE__ */ lazy(() => import('./P1WorkspacePages').then((module) => ({ default: module.AioWorkspacePage })))
const MultiStoreWorkspacePage = /* @__PURE__ */ lazy(() => import('./P1WorkspacePages').then((module) => ({ default: module.MultiStoreWorkspacePage })))

function WorkspaceFallback() {
  const { text } = useI18n()
  return <LoadingState label={text({ ja: 'MEO管理を読み込んでいます', en: 'Loading Local SEO workspace' })} />
}

function lazyPage(Page: React.ComponentType) {
  return <Suspense fallback={<WorkspaceFallback />}><Page /></Suspense>
}

function PausedWorkspacePage({ title }: { title: string }) {
  const { text } = useI18n()
  const message = text({ ja: 'この機能は現在利用できません。', en: 'This feature is currently unavailable.' })
  return <MeoWorkspacePageFrame title={title} description={null}>{() => <MeoWorkspaceSection title={message}>{null}</MeoWorkspaceSection>}</MeoWorkspacePageFrame>
}

export function LazyGbpProfileWorkspacePage() {
  const { text } = useI18n()
  return <PausedWorkspacePage title={text({ ja: 'GBP店舗情報', en: 'GBP profile' })} />
}

export function LazyReviewInboxWorkspacePage() { return lazyPage(ReviewInboxWorkspacePage) }
export function LazyPostWorkspacePage() { return lazyPage(PostWorkspacePage) }
export function LazyPerformanceWorkspacePage() { return lazyPage(PerformanceWorkspacePage) }
export function LazyAioWorkspacePage() { return lazyPage(AioWorkspacePage) }
export function LazyMultiStoreWorkspacePage() { return lazyPage(MultiStoreWorkspacePage) }
