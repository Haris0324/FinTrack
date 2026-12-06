import { NextResponse, type NextRequest } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongoose';
import SavedArticle from '@/models/SavedArticle';
import { sessionUserId, unauthorized } from '@/lib/user-session';

export const dynamic = 'force-dynamic';

export async function GET() {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  await connectToDatabase();
  const items = await SavedArticle.find({ userId }).sort({ createdAt: -1 }).limit(200).lean();
  return NextResponse.json(
    { success: true, items: items.map((i: any) => ({ ...i, _id: String(i._id) })), ids: items.map((i: any) => i.articleId) },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

/** Save a news article. The snapshot is read from the database, never from the client. */
export async function POST(req: NextRequest) {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  const { articleId } = await req.json().catch(() => ({}));
  if (typeof articleId !== 'string' || !mongoose.isValidObjectId(articleId)) {
    return NextResponse.json({ error: 'Invalid article' }, { status: 400 });
  }
  await connectToDatabase();
  const db = mongoose.connection.db;
  const n: any = await db?.collection('news').findOne({ _id: new mongoose.Types.ObjectId(articleId) });
  if (!n) return NextResponse.json({ error: 'Article no longer available' }, { status: 404 });
  if ((await SavedArticle.countDocuments({ userId })) >= 200) {
    return NextResponse.json({ error: 'You can save up to 200 articles. Remove some first.' }, { status: 400 });
  }
  await SavedArticle.updateOne(
    { userId, articleId },
    {
      $setOnInsert: {
        userId,
        articleId,
        title: n.title || 'Untitled',
        link: n.link || n.url || '',
        source: n.source || '',
        sentiment: String(n.sentiment || '').toUpperCase(),
        predictedDirection: n.predicted_direction || '',
        estimatedPriceChangePct: n.estimated_price_change_pct || '',
        impact: n.impact || '',
        priceAtNews: typeof n.price_at_news === 'number' ? n.price_at_news : null,
        publishedAt: n.published_at || n.scraped_at || null,
        actualDirection3h: n.actual_direction_3h || '',
        actualReturn3hPct: typeof n.actual_return_3h_pct === 'number' ? n.actual_return_3h_pct : null,
      },
    },
    { upsert: true }
  );
  return NextResponse.json({ success: true, message: 'Saved to your library' });
}

export async function PATCH(req: NextRequest) {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  const { id, note } = await req.json().catch(() => ({}));
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  await connectToDatabase();
  await SavedArticle.updateOne({ _id: id, userId }, { $set: { note: String(note || '').slice(0, 500) } });
  return NextResponse.json({ success: true, message: 'Note saved' });
}

export async function DELETE(req: NextRequest) {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  const sp = req.nextUrl.searchParams;
  const id = sp.get('id');
  const articleId = sp.get('articleId');
  await connectToDatabase();
  const filter = id && mongoose.isValidObjectId(id) ? { _id: id, userId } : articleId ? { articleId, userId } : null;
  if (!filter) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  await SavedArticle.deleteOne(filter);
  return NextResponse.json({ success: true, message: 'Removed from library' });
}
