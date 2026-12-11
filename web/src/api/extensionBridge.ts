import type { TopicPayload } from "../types";

export const DIGEST_BRIDGE_CHANNEL = "x-intel-to-x2gpt-v1";
const ACK_TIMEOUT_MS = 3_000;

export interface TweetBridgePayload {
  id: string;
  author: string;
  username: string;
  content: string;
  tweetUrl: string;
  externalLinks: string[];
  mediaUrls: string[];
  publishedAt?: string;
  extractedAt: string;
}

export interface ExtensionBridgeStatus {
  connected: boolean;
  extensionVersion?: string;
  capabilities?: Array<"tweet" | "topic">;
}

export interface TaskStatusEvent {
  taskId: string;
  targetId: string;
  status: string;
  message?: string;
}

export interface SendExtensionAck {
  ok: boolean;
  taskId?: string;
  duplicate?: boolean;
  error?: string;
  fallbackReason?: "not_connected" | "timeout" | "rejected";
}

type StatusListener = (status: ExtensionBridgeStatus) => void;
type TaskStatusListener = (event: TaskStatusEvent) => void;

interface PendingRequest {
  resolve: (ack: SendExtensionAck) => void;
  timer: ReturnType<typeof setTimeout>;
}

let currentStatus: ExtensionBridgeStatus = { connected: false };
const statusListeners = new Set<StatusListener>();
const taskStatusListeners = new Set<TaskStatusListener>();
const pendingRequests = new Map<string, PendingRequest>();
let listenerInstalled = false;
let reqCounter = 0;

function nextRequestId(): string {
  reqCounter += 1;
  return `xintel-${Date.now()}-${reqCounter}`;
}

function notifyStatus(next: ExtensionBridgeStatus): void {
  currentStatus = next;
  for (const listener of statusListeners) {
    listener(currentStatus);
  }
}

function handleWindowMessage(event: MessageEvent): void {
  if (typeof window === "undefined" || event.source !== window) {
    return;
  }
  const data = event.data;
  if (!data || typeof data !== "object") {
    return;
  }
  const msg = data as Record<string, unknown>;
  if (msg.channel !== DIGEST_BRIDGE_CHANNEL || typeof msg.type !== "string") {
    return;
  }

  if (msg.type === "X2GPT_DIGEST_READY" && msg.payload && typeof msg.payload === "object") {
    const payload = msg.payload as Record<string, unknown>;
    notifyStatus({
      connected: true,
      extensionVersion:
        typeof payload.extensionVersion === "string" ? payload.extensionVersion : undefined,
      capabilities: Array.isArray(payload.capabilities)
        ? (payload.capabilities.filter((c) => c === "tweet" || c === "topic") as Array<
            "tweet" | "topic"
          >)
        : ["tweet", "topic"],
    });
    return;
  }

  if (msg.type === "X2GPT_DIGEST_ACK" && typeof msg.requestId === "string") {
    const pending = pendingRequests.get(msg.requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    pendingRequests.delete(msg.requestId);
    const payload = (msg.payload ?? {}) as Record<string, unknown>;
    const ok = Boolean(payload.ok);
    pending.resolve({
      ok,
      taskId: typeof payload.taskId === "string" ? payload.taskId : undefined,
      duplicate: Boolean(payload.duplicate),
      error: typeof payload.error === "string" ? payload.error : undefined,
      fallbackReason: ok ? undefined : "rejected",
    });
    return;
  }

  if (msg.type === "X2GPT_DIGEST_TASK_STATUS" && msg.payload && typeof msg.payload === "object") {
    const payload = msg.payload as Record<string, unknown>;
    if (typeof payload.taskId === "string" && typeof payload.status === "string") {
      const eventItem: TaskStatusEvent = {
        taskId: payload.taskId,
        targetId: typeof payload.targetId === "string" ? payload.targetId : "",
        status: payload.status,
        message: typeof payload.message === "string" ? payload.message : undefined,
      };
      for (const listener of taskStatusListeners) {
        listener(eventItem);
      }
    }
  }
}

export function ensureBridgeInitialized(): void {
  if (listenerInstalled || typeof window === "undefined") {
    return;
  }
  listenerInstalled = true;
  window.addEventListener("message", handleWindowMessage);
  pingExtension();
}

export function pingExtension(): void {
  if (typeof window === "undefined") {
    return;
  }
  window.postMessage(
    {
      channel: DIGEST_BRIDGE_CHANNEL,
      requestId: nextRequestId(),
      type: "X2GPT_DIGEST_PING",
    },
    window.location.origin,
  );
}

export function getExtensionStatus(): ExtensionBridgeStatus {
  return currentStatus;
}

export function subscribeStatus(listener: StatusListener): () => void {
  ensureBridgeInitialized();
  statusListeners.add(listener);
  listener(currentStatus);
  return () => {
    statusListeners.delete(listener);
  };
}

export function subscribeTaskUpdates(listener: TaskStatusListener): () => void {
  ensureBridgeInitialized();
  taskStatusListeners.add(listener);
  return () => {
    taskStatusListeners.delete(listener);
  };
}

function sendBridgeRequest(
  type: "X2GPT_DIGEST_SEND_TOPIC" | "X2GPT_DIGEST_SEND_TWEET",
  payload: Record<string, unknown>,
): Promise<SendExtensionAck> {
  ensureBridgeInitialized();
  if (typeof window === "undefined" || !currentStatus.connected) {
    return Promise.resolve({
      ok: false,
      fallbackReason: "not_connected",
      error: "未检测到 X to ChatGPT 扩展，已自动切换为复制提示词兜底",
    });
  }

  const requestId = nextRequestId();
  return new Promise<SendExtensionAck>((resolve) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      resolve({
        ok: false,
        fallbackReason: "timeout",
        error: "扩展响应超时，已切换为复制提示词兜底",
      });
    }, ACK_TIMEOUT_MS);

    pendingRequests.set(requestId, { resolve, timer });
    window.postMessage(
      {
        channel: DIGEST_BRIDGE_CHANNEL,
        requestId,
        type,
        payload,
      },
      window.location.origin,
    );
  });
}

export function sendTopicToExtension(
  topic: TopicPayload,
  templateId?: string,
): Promise<SendExtensionAck> {
  return sendBridgeRequest("X2GPT_DIGEST_SEND_TOPIC", { topic, templateId });
}

export function sendTweetToExtension(
  tweet: TweetBridgePayload,
  templateId?: string,
): Promise<SendExtensionAck> {
  return sendBridgeRequest("X2GPT_DIGEST_SEND_TWEET", { tweet, templateId });
}
