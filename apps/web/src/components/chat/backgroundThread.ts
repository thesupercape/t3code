import { createContext } from "react";

/**
 * Inactive panes, threads under Settings or Usage and embedded chats leave window shortcuts
 * to the foreground chat. A thread pop-out takes the shortcuts in its own window.
 */
export const BackgroundThreadContext = createContext(false);

/** Includes nested side chats, which otherwise take shortcuts and record visits in their own pane. */
export const InactiveChatPaneContext = createContext(false);

/** True only for a thread kept mounted out of sight under Settings or Usage. */
export const HiddenThreadContext = createContext(false);
