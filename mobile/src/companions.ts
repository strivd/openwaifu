import { avatarNames, avatarVariants, type AvatarName, type AvatarVariant } from './avatars.mjs'

export const companions = ['Hiyori', 'Ren'] as const
export const designs = [...companions, ...avatarNames] as const
export type Companion = typeof companions[number]
export type VisualChoice = { name: Companion | AvatarName; variant: AvatarVariant }
export const defaultChoice: VisualChoice = { name: 'Hiyori', variant: 'Original' }

export function isCompanion(name: unknown): name is Companion {
  return companions.some(value => value === name)
}

export function validChoice(raw: unknown): raw is VisualChoice {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('name' in raw) || !('variant' in raw)) return false
  const { name, variant } = raw
  if (isCompanion(name)) return variant === 'Original'
  return avatarNames.some(value => value === name) && avatarVariants.some(value => value === variant)
}
