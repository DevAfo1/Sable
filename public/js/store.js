// Tiny in-memory cache for the signed-in user, model registry and preferences.
import { api } from './api.js'

export const store = {
  user: undefined,
  models: null,
  modelsConfigured: false,
  preferences: null,
}

export async function ensureUser(force = false) {
  if (store.user !== undefined && !force) return store.user
  try {
    const data = await api('/api/auth/session')
    store.user = data.user || null
  } catch (error) {
    store.user = null
  }
  return store.user
}

export function setUser(user) {
  store.user = user || null
}

export function clearStore() {
  store.user = null
  store.models = null
  store.modelsConfigured = false
  store.preferences = null
}

export async function ensureModels(force = false) {
  if (store.models && !force) return { models: store.models, configured: store.modelsConfigured }
  const data = await api('/api/models')
  store.models = data.models
  store.modelsConfigured = data.configured
  return data
}

export async function ensurePreferences(force = false) {
  if (store.preferences && !force) return store.preferences
  const data = await api('/api/preferences')
  store.preferences = data.preferences
  return store.preferences
}
