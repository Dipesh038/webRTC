import { useRouter } from './router';
import { SignalingProvider } from './hooks/SignalingProvider';
import { Landing } from './pages/Landing';
import { Room } from './pages/Room';

/**
 * `SignalingProvider` sits above the router on purpose: the WebSocket has to
 * outlive the navigation from the landing page into the room it just created.
 */
export default function App() {
  const { route, navigate } = useRouter();

  return (
    <SignalingProvider>
      {route.name === 'room' ? (
        // Keying on roomId means navigating between rooms builds a genuinely
        // fresh call rather than trying to mutate the old one into shape.
        <Room key={route.roomId} roomId={route.roomId} navigate={navigate} />
      ) : route.name === 'not-found' ? (
        <Landing
          navigate={navigate}
          initialError={{
            code: 'INVALID_ROOM_ID',
            message: 'That link does not point at a valid room. Ask for a new invite, or start your own call.',
            fatal: false,
          }}
        />
      ) : (
        <Landing navigate={navigate} />
      )}
    </SignalingProvider>
  );
}
