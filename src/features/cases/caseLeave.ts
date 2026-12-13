import { createContext, type RefObject } from 'react';

// A case can contain an inline editor as well as the case title. Both must
// finish their own save/discard flow before the workspace changes pages.
export type LeaveCase = (continueLeaving: () => void) => void;
export const CaseEditorLeave = createContext<RefObject<LeaveCase | null> | null>(null);
