import type { Metadata } from 'next';
import { Outfit } from 'next/font/google';
import './globals.css';

const outfit = Outfit({ subsets: ['latin'], variable: '--font-outfit' });

export const metadata: Metadata = {
  title: 'Tyto — Your inbox. Eyes free.',
  description: 'The voice-first AI assistant that reads and sends your Gmail — no typing, no swiping, just talk.',
  openGraph: {
    title: 'Tyto — Your inbox. Eyes free.',
    description: 'The voice-first AI assistant that reads and sends your Gmail — no typing, no swiping, just talk.',
    type: 'website',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={outfit.variable}>
      <body>{children}</body>
    </html>
  );
}
