// Historical runs may only have the identifier after the ticket was removed.
const localId=/^LOCAL\d{6,12}$/;
export const isLocalIssue=t=>t?.source==='local'||localId.test(typeof t==='string'?t:t?.id);
export const validIssueId=id=>typeof id==='string'&&(/^DTS\d{5,24}$/.test(id)||localId.test(id));
