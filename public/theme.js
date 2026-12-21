// Runs before the app so the first paint already has the right theme and page width.
document.documentElement.dataset.theme = localStorage.getItem('athena.theme') || 'system'
document.documentElement.dataset.width = localStorage.getItem('athena.width') || 'normal'
