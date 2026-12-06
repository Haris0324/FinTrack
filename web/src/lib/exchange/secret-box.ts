/**
 * AES-256-GCM encryption for exchange API credentials stored in MongoDB.
 * Key: EXCHANGE_ENCRYPTION_KEY = 32 random bytes, base64 (generate with
 *   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
 * Ciphertext format: v1:<iv b64>:<tag b64>:<data b64>
 */
import crypto from 'crypto';

function key(): Buffer {
  const raw = process.env.EXCHANGE_ENCRYPTION_KEY || '';
  const buf = Buffer.from(raw, 'base64');
  if (buf.length !== 32) {
    throw new Error('EXCHANGE_KEY_NOT_CONFIGURED');
  }
  return buf;
}

export function exchangeEncryptionReady(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

export function sealSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${data.toString('base64')}`;
}

export function openSecret(sealed: string): string {
  const [v, iv, tag, data] = String(sealed).split(':');
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('EXCHANGE_SECRET_CORRUPT');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
