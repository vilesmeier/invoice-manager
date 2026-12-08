import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

function deriveKey(keyMaterial: string): Buffer {
  if (!keyMaterial || keyMaterial.length < 16) {
    throw new Error('邮件凭据加密需要 MAIL_CREDENTIAL_KEY（至少 16 个字符）');
  }
  return scryptSync(keyMaterial, 'invoice-ledger/mail-credentials', 32);
}

/** AES-256-GCM：iv.tag.ciphertext，全部 base64。 */
export function encryptSecret(plain: string, keyMaterial: string): string {
  const key = deriveKey(keyMaterial);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join('.');
}

export function decryptSecret(payload: string, keyMaterial: string): string {
  const key = deriveKey(keyMaterial);
  const [ivPart, tagPart, dataPart] = payload.split('.');
  if (!ivPart || !tagPart || !dataPart) throw new Error('邮件凭据格式无效');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivPart, 'base64'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64')), decipher.final()]).toString('utf8');
}
