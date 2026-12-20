// Only for system messages. Keep ticket data, commands and model output intact.
export function agentDisplayText(text) {
  return String(text??'').replace(/(?<![\w./\\-])Pi(?: +(?:CLI|Agent))?\b(?![./\\-]\w)/g,'Agent')
    .replace(/\bpi --mode rpc\b/g,'Agent').replace(/\bspawn pi (ENOENT|EACCES|EPERM)\b/g,'Agent 启动失败（$1）');
}

// Older capability responses use this placeholder when no API model is enabled.
export const agentModelName=model=>model==='Pi CLI'?'Agent':model;
