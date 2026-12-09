export const nextShipmentStates = {
  preparing:["transit","ready","cancelled"], transit:["delivered","returning"],
  ready:["collected","cancelled"], returning:["returned"], returned:[], cancelled:[], delivered:[], collected:[]
} as const;
export type ShipmentState = keyof typeof nextShipmentStates;
export type Issue = "address" | "recipient" | "transport" | "weather" | "refused" | "road" | "other";
export function allowedShipmentStates(from:ShipmentState, pickup:boolean):ShipmentState[] {
  const next:readonly ShipmentState[] = nextShipmentStates[from];
  return next.filter(state => pickup ? state !== "transit" : state !== "ready");
}
export function deliverySummary(total:number, shipments:readonly {status:ShipmentState;quantity:number}[], pickup:boolean) {
  const count = (states:ShipmentState[]) => shipments.reduce((sum,s) => sum + (states.includes(s.status) ? s.quantity : 0),0);
  const finished = count(["delivered","collected"]);
  if (total > 0 && finished === total) return pickup ? "collected" : "delivered";
  if (finished > 0) return pickup ? "part_collected" : "part_delivered";
  const transit = count(["transit"]);
  if (transit > 0) return transit === total ? "transit" : "part_transit";
  const ready = count(["ready"]);
  if (ready > 0) return ready === total ? "ready" : "part_ready";
  if (count(["returning"])) return "returning";
  if (count(["preparing"])) return "preparing";
  if (count(["returned"])) return "returned";
  return "received";
}
