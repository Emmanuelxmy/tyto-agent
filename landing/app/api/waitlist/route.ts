import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
);

export async function POST(req: NextRequest) {
  const { email, type = 'waitlist' } = await req.json();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: 'Valid email required.' }, { status: 400 });
  }

  if (!['waitlist', 'tester'].includes(type)) {
    return NextResponse.json({ error: 'Invalid type.' }, { status: 400 });
  }

  const { error } = await supabase.from('waitlist').insert({ email, type });

  if (error) {
    if (error.code === '23505') {
      return NextResponse.json({ message: 'Already on the list!' }, { status: 200 });
    }
    return NextResponse.json({ error: 'Something went wrong.' }, { status: 500 });
  }

  return NextResponse.json({ message: 'You\'re on the list!' }, { status: 200 });
}
