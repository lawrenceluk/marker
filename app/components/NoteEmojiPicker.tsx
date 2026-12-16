"use client";

import EmojiPicker, { Theme, type PickerProps } from "emoji-picker-react";

// The picker's default array is recreated on mount and height changes. A new
// array rebuilds its index and drops matches for a search already in progress.
const NO_CUSTOM_EMOJIS: PickerProps["customEmojis"] = [];

export default function NoteEmojiPicker({ height, onSelect }: {
  height: number;
  onSelect: (emoji: string) => void;
}) {
  return (
    <EmojiPicker
      customEmojis={NO_CUSTOM_EMOJIS}
      theme={Theme.AUTO}
      width="100%"
      height={height}
      autoFocusSearch
      onEmojiClick={data => onSelect(data.emoji)}
    />
  );
}
