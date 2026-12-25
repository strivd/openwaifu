// Apply to Git paths even when a file was force-added despite .gitignore.
const roots = new Set(['Assets', 'mobile', 'packages', 'plugin', 'relay', 'scripts', 'website', '.github'])
const local = /^(?:private|artifacts|studio|node_modules|target|dist|\.cache|\.git|\.aws|\.ssh|\.openclaw.*|\.openwaifu|\.direnv|\.wrangler|xcuserdata)$/i
const config = /^(?:\.env(?!\.example$).*|\.dev\.vars.*|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?|auth-profiles\.json|.*(?:service[-_]?account|firebase-adminsdk).*\.json|google-services\.json|GoogleService-Info\.plist|wrangler\.(?:jsonc?|toml)|(?:key|local)\.properties|codemagic\.ya?ml)$/i
const archive = /\.(?:p8|p12|pfx|pem|cer|der|key|mobileprovision|provisionprofile|keychain(?:-db)?|keystore|jks|kdbx|ipa|apk|aab|tgz|zip|tar(?:\.gz)?|tfstate(?:\.backup)?|log)$/i
const generated = /^(?:mobile\/(?:ios|android|public)|plugin\/bin)\//i

export function checkPath(file) {
  const parts = file.split('/')
  if (parts.length > 1 && !roots.has(parts[0])) throw Error('Unexpected directory ' + parts[0])
  if (/[\\\x00-\x1f\x7f]/.test(file) || parts.some(p => !p || p === '.' || p === '..' ||
      local.test(p) || config.test(p) || archive.test(p)) || generated.test(file))
    throw Error('Review private or generated path ' + JSON.stringify(file))
}

export const homePath = /(?:\/(?:Users|home)\/[^/\s]+\/|[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s]+[\\/])/i
