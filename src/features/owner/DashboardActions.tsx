import { ChevronRight, FileText, PlugZap, QrCode, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router'
import { useI18n } from '../../shared/i18n'
import { ownerStorePath } from './store-scope'
import './OwnerNavigation.css'

type DashboardAction = {
  to: string
  title: string
  description: string
  icon: LucideIcon
}

function DashboardActionLink({ action }: { action: DashboardAction }) {
  const Icon = action.icon
  return (
    <Link className="dashboard-action" to={action.to}>
      <span className="dashboard-action__icon"><Icon aria-hidden="true" /></span>
      <span className="dashboard-action__copy">
        <strong>{action.title}</strong>
        <small>{action.description}</small>
      </span>
      <ChevronRight className="dashboard-action__chevron" aria-hidden="true" />
    </Link>
  )
}

export function DashboardActions({
  storeId,
  setup,
}: { storeId: string; setup?: boolean }) {
  const { text } = useI18n()
  const aiAction = {
    to: ownerStorePath(storeId, '/ai'),
    title: text({ ja: 'AI接続', en: 'AI connection' }),
    description: text({ ja: '口コミ文の生成に使うAIを設定します。', en: 'Set up the AI used to generate review text.' }),
    icon: PlugZap,
  }

  if (setup) {
    return (
      <section className="dashboard-actions dashboard-actions--optional" aria-labelledby="dashboard-optional-title">
        <h2 id="dashboard-optional-title">{text({ ja: '任意の設定', en: 'Optional setup' })}</h2>
        <DashboardActionLink action={aiAction} />
      </section>
    )
  }

  const actions = [
    {
      to: ownerStorePath(storeId, '/qr'),
      title: text({ ja: 'QR・共有リンク', en: 'QR & share link' }),
      description: text({ ja: '公開状態を確認し、アンケートを案内します。', en: 'Check publication status and share your survey.' }),
      icon: QrCode,
    },
    {
      to: ownerStorePath(storeId, '/survey'),
      title: text({ ja: 'アンケート編集', en: 'Edit survey' }),
      description: text({ ja: '質問や案内文を編集します。', en: 'Edit questions and survey messages.' }),
      icon: FileText,
    },
    aiAction,
  ]

  return (
    <nav className="dashboard-actions" aria-labelledby="dashboard-actions-title">
      <h2 id="dashboard-actions-title">{text({ ja: 'よく使う操作', en: 'Quick actions' })}</h2>
      <ul className="dashboard-actions__list">
        {actions.map((action) => (
          <li key={action.to}><DashboardActionLink action={action} /></li>
        ))}
      </ul>
    </nav>
  )
}
