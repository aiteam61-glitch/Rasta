import { Navigate, Route, Routes } from "react-router-dom";
import { AreaLayout } from "./layouts/AreaLayout";
import { Login } from "./pages/Login";
import { AreaHome } from "./pages/AreaHome";
import { Onboarding } from "./features/onboarding/Onboarding";
import { RiderIndex, RiderToday } from "./features/rider/RiderToday";
import { PlannerPage } from "./features/ops/PlannerPage";

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/rider" element={<AreaLayout area="rider" title="Rider" />}>
        <Route index element={<RiderIndex />} />
        <Route path="today" element={<RiderToday />} />
        <Route path="onboarding" element={<Onboarding />} />
      </Route>
      <Route path="/driver" element={<AreaLayout area="driver" title="Driver" />}>
        <Route index element={<AreaHome area="driver" />} />
      </Route>
      <Route path="/ops" element={<AreaLayout area="ops" title="Operations" />}>
        <Route index element={<AreaHome area="ops" />} />
        <Route path="planner" element={<PlannerPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
