import React, { useState } from 'react';
import { LayoutChangeEvent, ScrollView } from 'react-native';

// As tall as its words, up to whatever bounds its parent sets; past that it
// scrolls. Only the largest Dynamic Type sizes get there. It doesn't scroll
// otherwise, because a drag would then eat a tap.
export default function FitOrScroll({ children }: { children: React.ReactNode }) {
  const [room, setRoom] = useState(0);
  const [content, setContent] = useState(0);
  const over = content > room + 1;
  return (
    <ScrollView
      style={{ flexGrow: 0 }}
      onLayout={(e: LayoutChangeEvent) => setRoom(e.nativeEvent.layout.height)}
      onContentSizeChange={(_w, h) => setContent(h)}
      scrollEnabled={over}
      showsVerticalScrollIndicator={over}
      bounces={false}
    >
      {children}
    </ScrollView>
  );
}
