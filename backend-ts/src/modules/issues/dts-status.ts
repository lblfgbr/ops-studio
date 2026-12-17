// DTS supplies the node name separately from deployment-specific workflow codes.
// Match the two names used by DtsTickets; an unknown numeric code alone proves nothing.
export function isDtsClosed(status='',code=''){
 return !['DTS001','DTS009'].includes(code.trim())&&['关闭','已关闭'].includes(status.trim());
}

export function isDtsCancelled(status=''){
 return ['已撤销','撤销','已取消','已作废','作废'].includes(status.trim());
}
