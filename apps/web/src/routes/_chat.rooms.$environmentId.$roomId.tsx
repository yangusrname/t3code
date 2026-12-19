import { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { HermesRoomView } from "../components/personalAgent/HermesRoomView";

export const Route = createFileRoute("/_chat/rooms/$environmentId/$roomId")({
  component: HermesRoomRouteComponent,
});

function HermesRoomRouteComponent() {
  const { environmentId, roomId } = Route.useParams();
  return <HermesRoomView environmentId={EnvironmentId.make(environmentId)} roomId={roomId} />;
}
