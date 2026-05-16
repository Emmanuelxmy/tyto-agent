import type { Metadata } from 'next';
import { Outfit } from 'next/font/google';
import './globals.css';

const outfit = Outfit({ subsets: ['latin'], variable: '--font-outfit' });

export const metadata: Metadata = {
  title: 'Tyto — Email by voice. Built for blind and VI users.',
  description: 'Tyto is a voice-first iOS email assistant for blind and low-vision users. Tap, speak, done. Join the waitlist.',
  openGraph: {
    title: 'Tyto — Email by voice. Built for blind and VI users.',
    description: 'Tyto is a voice-first iOS email assistant for blind and low-vision users. Tap, speak, done. Join the waitlist.',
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
