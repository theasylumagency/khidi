import { getDb } from "@khidi/db";
import { AppError } from "@khidi/shared";
import { assertRoleAllowed } from "@khidi/auth";
import { driverContactLink,shipmentCommand } from "@khidi/fulfillment/shipments";
import { getCurrentPrincipal } from "../../../lib/session.ts";
import { assertSecurityOrigin } from "../../../lib/security-origin.ts";
import { parseBoundedObjectJson,readBoundedText } from "../../../lib/request-body.ts";
import { scanningErrorResponse } from "../../../lib/scanning-response.ts";

export async function POST(request:Request) {
  try {
    const principal = await getCurrentPrincipal({allowDriver:true});
    if (!principal) throw new AppError("UNAUTHORIZED","Login required.");
    assertRoleAllowed(principal,["ADMIN","ORDER_MANAGER","DRIVER"]);
    assertSecurityOrigin(request);
    const input = parseBoundedObjectJson(await readBoundedText(request,16384));
    if(input.op==="contact") {
      assertRoleAllowed(principal,["DRIVER"]);
      return Response.json(await driverContactLink(getDb(),principal.userId,input.shipment),{headers:{"Cache-Control":"no-store"}});
    }
    const result = await shipmentCommand(getDb(),principal.userId,request.headers.get("idempotency-key")??"",input);
    return Response.json(result.body,{status:result.status,headers:{"Cache-Control":"no-store"}});
  } catch(error) { return scanningErrorResponse(error); }
}
