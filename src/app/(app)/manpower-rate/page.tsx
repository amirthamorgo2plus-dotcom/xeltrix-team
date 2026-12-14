import { redirect } from "next/navigation";
import { getMyMembership } from "@/lib/data";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RateClient } from "./rate-client";

export default async function ManpowerRatePage() {
  const me = await getMyMembership();
  if ((me as { attendance_only?: boolean } | null)?.attendance_only) {
    redirect("/attendance");
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Manpower rate</h1>
        <p className="text-sm text-zinc-500">
          Enter the salary the customer wants each worker paid. See the in-hand pay, every statutory cost and
          the monthly rate to quote.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Build a rate</CardTitle>
        </CardHeader>
        <CardContent>
          <RateClient />
        </CardContent>
      </Card>
    </div>
  );
}
