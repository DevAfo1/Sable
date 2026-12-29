// Runs before first paint so the saved theme never flashes.
(function () {
  var preference = 'system'
  try {
    var saved = localStorage.getItem('sable-theme')
    if (saved === 'light' || saved === 'dark' || saved === 'system') preference = saved
  } catch (error) { /* storage may be blocked; fall back to system */ }
  var dark = preference === 'dark' || (preference === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.themePref = preference
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
})()
