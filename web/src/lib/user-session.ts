import { getServerSession } from 'next-auth/next';
import mongoose from 'mongoose';
import { authOptions } from '@/lib/auth-options';

export async function sessionUserId(): Promise<string | null> {
  const session = await getServerSession(authOptions);
  const id = (session?.user as any)?.id;
  return typeof id === 'string' && mongoose.isValidObjectId(id) ? id : null;
}

export const unauthorized = () => Response.json({ error: 'Unauthorized' }, { status: 401 });
