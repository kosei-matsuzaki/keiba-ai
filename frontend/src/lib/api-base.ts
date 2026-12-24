import { isRemote } from './remote';

export async function getApiBaseUrl(): Promise<string> {
  if (isRemote) return window.location.origin;
  return import.meta.env.VITE_KEIBA_API_BASE_URL ?? 'http://127.0.0.1:8765';
}
