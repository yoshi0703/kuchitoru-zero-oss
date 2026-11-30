import { createBrowserRouter, Navigate } from 'react-router'
import { AgencyComparisonPage, agencyComparisonPath } from '../features/agency-comparison/AgencyComparisonPage'
import { AuthCallbackPage, ForgotPasswordPage, LoginPage, RegisterPage, UpdatePasswordPage } from '../features/auth/AuthPages'
import { ContactPage, LandingPage, NotFoundPage } from '../features/landing/PublicPages'
import { DeveloperEvidencePage } from '../features/developer-api/DeveloperEvidencePage'
import { DeveloperTokensPage } from '../features/developer-api/DeveloperTokensPage'
import { MeoFeatureRoute } from '../features/meo/MeoFeatureRoute'
import { ConnectionCenterPage } from '../features/meo/ConnectionCenterPage'
import {
  LazyGbpHealthPage,
  LazyGbpInsightsPage,
  LazyInstagramToGbpPage,
  LazyLocalAuditPage,
  LazyMeoRankPage,
  LazyReviewReplyPage,
} from '../features/meo/MeoLazyPages'
import {
  LazyAioWorkspacePage,
  LazyGbpProfileWorkspacePage,
  LazyMultiStoreWorkspacePage,
  LazyPerformanceWorkspacePage,
  LazyPostWorkspacePage,
  LazyReviewInboxWorkspacePage,
} from '../features/meo-workspace/MeoWorkspaceLazyPages'
import { FeedbackComplaintsPage } from '../features/feedback-complaints/FeedbackComplaintsPage'
import { AnalyzeHubPage, CollectHubPage, MeoHubPage, SettingsHubPage } from '../features/owner/OwnerHubPages'
import { OwnerLayout } from '../features/owner/OwnerLayout'
import { LegacyOwnerRouteRedirect } from '../features/owner/LegacyOwnerRouteRedirect'
import { StoreListPage } from '../features/owner/StoreListPage'
import { SurveySettingsPage } from '../features/owner/SurveySettingsPage'
import {
  AccountPage,
  AiConnectionPage,
  DashboardPage,
  InterviewDetailPage,
  InterviewsPage,
  QrPage,
  StorePage,
  SummaryPage,
} from '../features/owner/OwnerPages'
import { SurveySharingPage } from '../features/public-interview/SurveySharing'
import { surveySharingPaths } from '../features/public-interview/public-interview-api'
import { PublicInterviewPage } from '../features/public-interview/PublicInterviewPage'
import { RequireAuth } from './RequireAuth'
import { InvitationAcceptancePage } from '../features/meo-workspace/InvitationAcceptancePage'
import { BatchDiagnosisPage, batchDiagnosisPath } from '../features/batch-diagnosis/BatchDiagnosisPage'

export const router = createBrowserRouter([
  { path: '/', element: <LandingPage /> },
  { path: '/contact', element: <ContactPage /> },
  { path: '/login', element: <LoginPage /> },
  { path: '/register', element: <RegisterPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/auth/callback', element: <AuthCallbackPage /> },
  { path: '/auth/update-password', element: <UpdatePasswordPage /> },
  { path: surveySharingPaths.feedback, element: <SurveySharingPage /> },
  { path: surveySharingPaths.webhook, element: <SurveySharingPage purpose="webhook" /> },
  { path: surveySharingPaths.complaint, element: <SurveySharingPage purpose="complaint" /> },
  { path: surveySharingPaths.review, element: <SurveySharingPage purpose="review" /> },
  { path: '/s/:publicSlug', element: <PublicInterviewPage /> },
  {
    element: <RequireAuth />,
    children: [
      { path: '/onboarding', element: <Navigate to="/dashboard" replace /> },
      { path: '/dashboard', element: <StoreListPage /> },
      { path: agencyComparisonPath, element: <AgencyComparisonPage /> },
      { path: '/dashboard/invitations/accept', element: <InvitationAcceptancePage /> },
      { path: '/dashboard/collect', element: <LegacyOwnerRouteRedirect suffix="/collect" /> },
      { path: '/dashboard/analyze', element: <LegacyOwnerRouteRedirect suffix="/analyze" /> },
      { path: '/dashboard/settings', element: <LegacyOwnerRouteRedirect suffix="/settings" /> },
      { path: '/dashboard/qr', element: <LegacyOwnerRouteRedirect suffix="/qr" /> },
      { path: '/dashboard/survey', element: <LegacyOwnerRouteRedirect suffix="/survey" /> },
      { path: '/dashboard/interviews', element: <LegacyOwnerRouteRedirect suffix="/interviews" /> },
      { path: '/dashboard/interviews/:id', element: <LegacyOwnerRouteRedirect suffix="/interviews" includeLegacyId /> },
      { path: '/dashboard/summary', element: <LegacyOwnerRouteRedirect suffix="/summary" /> },
      { path: '/dashboard/store', element: <LegacyOwnerRouteRedirect suffix="/store" /> },
      { path: '/dashboard/connections', element: <LegacyOwnerRouteRedirect suffix="/connections" /> },
      { path: '/dashboard/ai', element: <LegacyOwnerRouteRedirect suffix="/ai" /> },
      { path: batchDiagnosisPath, element: <BatchDiagnosisPage /> },
      {
        path: '/account',
        element: <OwnerLayout />,
        children: [
          { index: true, element: <AccountPage /> },
          { path: 'developer-tokens', element: <DeveloperTokensPage /> },
        ],
      },
      {
        path: '/dashboard/stores/:storeId',
        element: <OwnerLayout />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'collect', element: <CollectHubPage /> },
          { path: 'analyze', element: <AnalyzeHubPage /> },
          { path: 'settings', element: <SettingsHubPage /> },
          { path: 'developer-evidence', element: <DeveloperEvidencePage /> },
          { path: 'qr', element: <QrPage /> },
          { path: 'survey', element: <SurveySettingsPage /> },
          { path: 'interviews', element: <InterviewsPage /> },
          { path: 'interviews/complaints', element: <FeedbackComplaintsPage /> },
          { path: 'interviews/:id', element: <InterviewDetailPage /> },
          { path: 'summary', element: <SummaryPage /> },
          { path: 'store', element: <StorePage /> },
          { path: 'connections', element: <ConnectionCenterPage /> },
          { path: 'ai', element: <AiConnectionPage /> },
          { path: 'meo', element: <MeoHubPage /> },
          { path: 'meo/local-audit', element: <LazyLocalAuditPage /> },
          { path: 'meo/workspace', element: import.meta.env.DEV ? <Navigate to="profile" replace /> : <NotFoundPage /> },
          { path: 'meo/workspace/profile', element: import.meta.env.DEV ? <LazyGbpProfileWorkspacePage /> : <NotFoundPage /> },
          { path: 'meo/workspace/reviews', element: import.meta.env.DEV ? <LazyReviewInboxWorkspacePage /> : <NotFoundPage /> },
          { path: 'meo/workspace/posts', element: import.meta.env.DEV ? <LazyPostWorkspacePage /> : <NotFoundPage /> },
          { path: 'meo/workspace/performance', element: import.meta.env.DEV ? <LazyPerformanceWorkspacePage /> : <NotFoundPage /> },
          { path: 'meo/workspace/aio', element: import.meta.env.DEV ? <LazyAioWorkspacePage /> : <NotFoundPage /> },
          { path: 'meo/workspace/multistore', element: import.meta.env.DEV ? <LazyMultiStoreWorkspacePage /> : <NotFoundPage /> },
          { path: 'meo/review-reply', element: <MeoFeatureRoute featureKey="review_reply"><LazyReviewReplyPage /></MeoFeatureRoute> },
          { path: 'meo/rank', element: <MeoFeatureRoute featureKey="meo_rank"><LazyMeoRankPage /></MeoFeatureRoute> },
          { path: 'meo/insights', element: <MeoFeatureRoute featureKey="gbp_insights"><LazyGbpInsightsPage /></MeoFeatureRoute> },
          { path: 'meo/health', element: <MeoFeatureRoute featureKey="gbp_health"><LazyGbpHealthPage /></MeoFeatureRoute> },
          { path: 'meo/instagram', element: <MeoFeatureRoute featureKey="instagram_to_gbp"><LazyInstagramToGbpPage /></MeoFeatureRoute> },
        ],
      },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
])
