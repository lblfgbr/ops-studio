// Only for platform-generated messages. Never translate commands, identifiers,
// signatures, user input, model output or stored copies of sent messages.
export function agentMessage(message:string){
 if(!message)return message;
 return message.replace(/\bspawn pi(?:\.(?:cmd|bat|exe))? (ENOENT|EPERM|EACCES)\b/gi,'无法启动 Agent（$1）')
  .replace(/(?<![\w./\\-])pi(?:[ \t]+(?:cli|agent))?(?=[ \t]*(?:[\p{Script=Han}]|RPC\b|[：，。、；（）]|$))/giu,'Agent');
}
