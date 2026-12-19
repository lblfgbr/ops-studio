// DTS supplies the node name separately from deployment-specific workflow codes.
// Match the two names used by DtsTickets; an unknown numeric code alone proves nothing.
export function isDtsClosed(status='',code=''){
 return !['DTS001','DTS009'].includes(code.trim())&&['关闭','已关闭'].includes(status.trim());
}

export function isDtsCancelled(status=''){
 return ['已撤销','撤销','已取消','已作废','作废'].includes(status.trim());
}

// Older tickets store the code in status when DTS did not return a node name.
// Do not let a code override a different explicit workflow node.
export function isDtsDeveloperFix(status='',code=''){
 const name=status.trim(),node=code.trim();
 if(!name||name==='DTS009')return (node||name)==='DTS009';
 return ['开发人员实施修改','开发人员修改'].includes(name)&&(!/^DTS\d+$/.test(node)||node==='DTS009');
}
