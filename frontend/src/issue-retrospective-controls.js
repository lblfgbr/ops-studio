const paths={
 expand:'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
 collapse:'M20 4l-7 7h6m-6 0V5M4 20l7-7H5m6 0v6',pause:'M8 5v14M16 5v14',
 left:'M20 12H4m7-7-7 7 7 7',
 spark:'M10 4c1.2 6 2 7 8 8-6 1.1-6.8 2.1-8 8-1.1-5.9-2-6.9-8-8 6-1 6.9-2 8-8Z M19 2v6m-3-3h6 M19 16v5m-2.5-2.5h5',
 ticket:'M3 5h18v4a3 3 0 0 0 0 6v4H3v-4a3 3 0 0 0 0-6zM14 5v2m0 4v2m0 4v2',
 branch:'M6 4v12m5 3h3a4 4 0 0 0 4-4V9 M6 16a3 3 0 1 0 0 6 3 3 0 1 0 0-6M18 3a3 3 0 1 0 0 6 3 3 0 1 0 0-6',
 merge:'M5 8v8M5 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6M5 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6M19 16v-5a6 6 0 0 0-6-6h-2m3-3-3 3 3 3M19 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
 edit:'m15 5 4 4M4 16 17 3a2 2 0 0 1 3 3L7 19l-4 1zM12 20h9',arrow:'M4 12h15m-6-6 6 6-6 6',
 document:'M8 3H5a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1h-3M8 2h8v4H8zM8 11h8m-8 5h5',
 again:'M20 11a8 8 0 1 0-2 6M20 4v7h-7M10 9l5 3-5 3z',
 rules:'M4 5h16v14H4z M8 9h8 M8 13l2 2 5-4',book:'M12 5Q7 2 2 4v15q5-2 10 1 5-3 10-1V4q-5-2-10 1V20',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
 help:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M9 9a3 3 0 1 1 5 2.3l-2 1.8V14m0 3h.01',
 next:'m9 6 6 6-6 6',copy:'M9 9h12v12H9z M15 5V3H3v12h2',
 check:'m4 12 5 5 11-11',link:'M10 14a4.5 4.5 0 0 0 6.5 0l4-4A4.6 4.6 0 0 0 14 3.5L12 5.5 M14 10a4.5 4.5 0 0 0-6.5 0l-4 4a4.6 4.6 0 0 0 6.5 6.5l2-2',
 code:'m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18',down:'m6 9 6 6 6-6',up:'m6 15 6-6 6 6'
};
export const icon=name=>name?`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`:'';
export const safe=text=>String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
