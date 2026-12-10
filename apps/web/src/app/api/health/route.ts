import { BEIJING_TIMEZONE, todayBeijingDate } from "@work-image/shared";
import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({
    status: "ok",
    service: "web",
    timezone: BEIJING_TIMEZONE,
    todayBeijingDate: todayBeijingDate(),
  });
}
