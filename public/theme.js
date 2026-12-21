// Runs before the app so the first paint already has the right theme.
document.documentElement.dataset.theme = localStorage.getItem('athena.theme') || 'system'
