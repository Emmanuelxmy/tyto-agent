import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get('code');
  const type = searchParams.get('type') ?? 'waitlist';
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://tyto-landing.vercel.app';

  if (code) {
    const cookieStore = cookies();
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options),
            );
          },
        },
      },
    );

    const {
      data: { session },
    } = await supabase.auth.exchangeCodeForSession(code);

    if (session?.user?.email) {
      const db = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      );
      // Upsert so re-clicking the link is idempotent
      await db
        .from('waitlist')
        .upsert(
          { email: session.user.email, type, confirmed: true },
          { onConflict: 'email' },
        );
    }
  }

  return NextResponse.redirect(`${appUrl}/confirmed`);
}
