const setup = document.getElementById('install')
const tabs = setup.querySelector('.install-tabs')
const methods = [...tabs.querySelectorAll('button')]
const code = setup.querySelector('.cmd code')
const copy = setup.querySelector('.cmd button')
const status = setup.querySelector('.cmd [role=status]')
const installCommand = code.textContent
const agent = document.createElement('b')
let clear
let request = 0

function clearFeedback() {
  request++
  clearTimeout(clear)
  status.textContent = ''
  copy.classList.remove('copied')
}

function selectMethod(method) {
  clearFeedback()
  for (const button of methods) button.setAttribute('aria-pressed', button.dataset.method === method)
  for (const hint of setup.querySelectorAll('[data-hint]')) hint.hidden = hint.dataset.hint !== method
  if (method === 'pair') {
    code.replaceChildren('openwaifu pair ', agent)
    copy.setAttribute('aria-label', 'Copy pairing command')
  } else {
    code.textContent = installCommand
    copy.setAttribute('aria-label', 'Copy install command')
  }
}

function selectCompanion(name) {
  clearFeedback()
  agent.textContent = name
}
selectCompanion(document.querySelector('[data-select][aria-pressed=true]').dataset.select)
document.querySelector('.poster').addEventListener('companion', event => selectCompanion(event.detail))

for (const button of methods) {
  button.addEventListener('click', () => selectMethod(button.dataset.method))
  button.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const next = methods.find(other => other !== button)
    next.focus()
    next.click()
  })
}

copy.addEventListener('click', async () => {
  clearFeedback()
  const current = request
  let copied = false
  try {
    await navigator.clipboard.writeText(code.textContent)
    copied = true
  } catch {
    // A late rejection must never copy a different agent's command.
    if (current !== request) return
    const selection = window.getSelection()
    selection.selectAllChildren(code)
    try {
      copied = document.execCommand('copy')
    } catch {}
    if (copied) selection.removeAllRanges()
  }
  if (current !== request) return
  status.textContent = copied ? 'Copied' : 'Select and copy'
  copy.classList.toggle('copied', copied)
  clear = setTimeout(clearFeedback, 1800)
})

tabs.hidden = copy.hidden = false
selectMethod('npm')
function openSection() {
  if (location.hash === '#pairing') document.getElementById('pairing').open = true
  if (location.hash === '#npm') selectMethod('npm')
}
window.addEventListener('hashchange', openSection)
openSection()
