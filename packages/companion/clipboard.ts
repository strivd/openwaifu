export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Some embedded WebViews don't expose the async Clipboard API.
    const field = document.createElement('textarea')
    field.value = text
    field.readOnly = true
    field.style.cssText = 'position:fixed;top:0;opacity:0'
    document.body.append(field)
    try {
      field.select()
      return document.execCommand('copy')
    } catch { return false }
    finally { field.remove() }
  }
}
