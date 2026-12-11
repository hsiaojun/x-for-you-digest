export interface ExtractedPost {
  tweetId: string;
  authorHandle: string | null;
  authorName: string | null;
  text: string | null;
  canonicalUrl: string;
  publishedAt: string | null;
  isReply: boolean;
  isRepost: boolean;
  isQuote: boolean;
  isPromoted: boolean;
  hasImage: boolean;
  hasVideo: boolean;
  externalLinks?: string[];
  mediaUrls?: string[];
}

export interface StoredPost extends ExtractedPost {
  firstSeenAt: string;
  lastSeenAt: string;
  dailySeenCount?: number;
}
