import { DATA_API_ORIGIN } from '../../../shared/config/service-config';

export function authServiceUrl(path: string) {
  const url = new URL(path, process.env.MIKDATA_AUTH_ORIGIN ?? DATA_API_ORIGIN);
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new Error('Invalid MikData auth origin');
  return url;
}
