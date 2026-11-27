// 报错给作者看（或者写进日志）之前先过一遍。
//
// LangChain / LangGraph 会在报错后面缀一段「Troubleshooting URL: 它自己的文档地址」
// （库里统一加的：key 不对、限流、模型不存在、调工具次数太多……都带），作者用不上，去掉。
// 服务商自己回的那句（比如 401 Incorrect API key provided）原样留着。

export function cleanErrorMessage(message: string): string {
  return message.replace(/\s*Troubleshooting URL:[^\n]*/g, '').trim()
}

/** catch 到的东西 → 一句能给作者看的话 */
export const errText = (e: unknown): string => cleanErrorMessage(e instanceof Error ? e.message : String(e))
