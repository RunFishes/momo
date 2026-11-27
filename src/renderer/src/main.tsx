import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './globals.css'
import './theme.less'
import './lib/platform'
import { App } from './App'
import { AgentWindow } from './AgentWindow'
import { watchTheme } from './lib/theme'

// 外观（跟随系统 / 浅色 / 深色 / 纸张）：渲染前先上色，第一帧就对
watchTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* 同一套页面：?view=agent 是拉出来的会话窗口 */}
    {new URLSearchParams(location.search).get('view') === 'agent' ? <AgentWindow /> : <App />}
  </StrictMode>,
)
