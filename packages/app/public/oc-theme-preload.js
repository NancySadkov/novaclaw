;(function () {
  var isDark = matchMedia("(prefers-color-scheme: dark)").matches
  document.documentElement.dataset.theme = "nova"
  document.documentElement.dataset.colorScheme = isDark ? "dark" : "light"
  document.documentElement.style.backgroundColor = isDark ? "#080808" : "#fafafa"
  var metas = document.querySelectorAll("meta[name='theme-color']")
  if (metas.length > 0) metas[0].setAttribute("content", isDark ? "#080808" : "#fafafa")
})()
