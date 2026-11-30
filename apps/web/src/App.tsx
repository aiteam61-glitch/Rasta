import { Navigate, Route, Routes } from "react-router-dom";
import { AreaLayout } from "./layouts/AreaLayout";
import { Login } from "./pages/Login";
import { OpsHome } from "./pages/AreaHome";
import { DriverApp } from "./features/driver/DriverApp";
import { Onboarding } from "./features/onboarding/Onboarding";
import { RiderIndex, RiderToday } from "./features/rider/RiderToday";
import { PlannerPage } from "./features/ops/PlannerPage";
import { LivePage } from "./features/ops/LivePage";
import { EconomicsPage } from "./features/ops/EconomicsPage";
import { BillingPage } from "./features/billing/BillingPage";
import { TripPage } from "./features/trip/TripPage";
import { AlertsPage } from "./features/notifications/AlertsPage";
import { ChildrenPage } from "./features/handover/ChildrenPage";
import { ReceiverCardPage } from "./features/handover/ReceiverCard";
import { SmsPanel } from "./features/demo/SmsPanel";

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/demo/sms" element={<SmsPanel />} />
      <Route path="/rider" element={<AreaLayout area="rider" title="Rider" />}>
        <Route index element={<RiderIndex />} />
        <Route path="today" element={<RiderToday />} />
        <Route path="onboarding" element={<Onboarding />} />
        <Route path="trip/:id" element={<TripPage />} />
        <Route path="alerts" element={<AlertsPage />} />
        <Route path="children" element={<ChildrenPage />} />
        <Route path="billing" element={<BillingPage />} />
        <Route path="children/:riderId/guardians/:guardianId/card" element={<ReceiverCardPage />} />
      </Route>
      <Route path="/driver" element={<AreaLayout area="driver" title="Driver" />}>
        <Route index element={<DriverApp />} />
      </Route>
      <Route path="/ops" element={<AreaLayout area="ops" title="Operations" />}>
        <Route index element={<OpsHome />} />
        <Route path="live" element={<LivePage />} />
        <Route path="economics" element={<EconomicsPage />} />
        <Route path="planner" element={<PlannerPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
