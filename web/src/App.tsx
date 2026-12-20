import { Navigate, Route, Routes, useParams } from "react-router-dom";
import { LiveProvider, useLive } from "./lib/liveStore";
import { useTheme } from "./lib/theme";
import { LinearShell } from "./linear/LinearShell";
import { LinearSessions } from "./linear/LinearSessions";
import { LinearZoom } from "./linear/LinearZoom";
import { MockupReview } from "./linear/MockupReview";
import { LinearApprovals } from "./linear/LinearApprovals";
import { LinearHistory } from "./linear/LinearHistory";
import { LinearSettings } from "./linear/LinearSettings";
import { ChatView } from "./linear/ChatView";
import { AuthGate } from "./linear/AuthGate";

/** The overview lists chat dialogs as "chat:<id>" sessions; those open in the chat view. */
function SessionRoute() {
  const { id = "" } = useParams();
  const { sessions } = useLive();
  return id.startsWith("chat:") ? <Navigate to={`/chat/${encodeURIComponent(id.slice(5))}`} replace /> : <LinearZoom key={id || sessions[0]?.uid} />;
}

function ChatRoute() {
  const { id } = useParams();
  return <ChatView key={id} />;
}

export default function App() {
  useTheme();
  return (
    <AuthGate>
      <LiveProvider>
        <Routes>
          <Route element={<LinearShell />}>
            <Route index element={<LinearSessions />} />
            <Route path="session" element={<SessionRoute />} />
            <Route path="session/:id" element={<SessionRoute />} />
            <Route path="chat/:id" element={<ChatRoute />} />
            {/* Preserve old push links without keeping a separate inbox page. */}
            <Route path="inbox" element={<Navigate to="/" replace />} />
            <Route path="mockups" element={<MockupReview />} />
            <Route path="approvals" element={<LinearApprovals />} />
            <Route path="history" element={<LinearHistory />} />
            <Route path="settings" element={<LinearSettings />} />
          </Route>
        </Routes>
      </LiveProvider>
    </AuthGate>
  );
}
