const setup = document.getElementById('install')
const methods = setup.querySelectorAll('[data-method]')
const paths = setup.querySelectorAll('[data-instructions]')
setup.querySelector('.switch').hidden = false
for (const button of methods) {
  button.addEventListener('click', () => {
    for (const item of methods) item.setAttribute('aria-pressed', item === button)
    for (const path of paths) path.hidden = path.dataset.instructions !== button.dataset.method
  })
}
for (const row of setup.querySelectorAll('.cmd')) {
  const button = row.querySelector('button')
  const code = row.querySelector('code')
  const status = row.querySelector('[role=status]')
  button.hidden = false
  let clear
  button.addEventListener('click', async () => {
    clearTimeout(clear)
    let copied = false
    try {
      await navigator.clipboard.writeText(code.textContent)
      copied = true
    } catch {
      const selection = window.getSelection()
      selection.selectAllChildren(code)
      try {
        copied = document.execCommand('copy')
      } catch {}
      if (copied) selection.removeAllRanges()
    }
    status.textContent = copied ? 'Copied' : 'Select and copy'
    button.classList.toggle('copied', copied)
    clear = setTimeout(() => {
      status.textContent = ''
      button.classList.remove('copied')
    }, 1800)
  })
}
function openPairing() {
  if (location.hash === '#pairing') document.getElementById('pairing').open = true
}
window.addEventListener('hashchange', openPairing)
openPairing()
