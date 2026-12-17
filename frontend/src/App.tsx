import React from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "./app/AuthContext";
import { RoleGuard } from "./app/RoleGuard";
import { AppShell } from "./components/layout/AppShell";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { ToastProvider } from "./components/ui/ToastContext";
import { LoginPage } from "./features/auth/LoginPage";
import { ChangePasswordPage } from "./features/auth/ChangePasswordPage";
import { MfaSetupPage } from "./features/auth/MfaSetupPage";
import { AdminDashboardPage } from "./features/admin/AdminDashboardPage";
import { AuditLogsPage } from "./features/admin/AuditLogsPage";
import { FinancePage } from "./features/admin/FinancePage";
import { TeacherDashboardPage } from "./features/teacher/TeacherDashboardPage";
import { GroupLessonBuilderPage } from "./features/teacher/GroupLessonBuilderPage";
import { SubmissionsReviewPage } from "./features/teacher/SubmissionsReviewPage";
import { QuizBankPage } from "./features/teacher/QuizBankPage";
import { StudentDashboardPage } from "./features/student/StudentDashboardPage";
import { LessonPlayerPage } from "./features/student/LessonPlayerPage";
import { AssignmentWorkspacePage } from "./features/student/AssignmentWorkspacePage";
import { SchedulePage } from "./features/schedule/SchedulePage";
import { CoursesListPage } from "./features/courses/CoursesListPage";
import { CourseDetailPage } from "./features/courses/CourseDetailPage";
import { RequestsPage } from "./features/center/RequestsPage";
import { NotificationsPage } from "./features/center/NotificationsPage";
import { PerformanceAnalyticsPage } from "./features/center/PerformanceAnalyticsPage";
import { AssignmentTemplatesPage } from "./features/center/AssignmentTemplatesPage";
import { StudentLeaderboardPage } from "./features/student/StudentLeaderboardPage";

const queryClient = new QueryClient();

const HomeRedirect: React.FC = () => {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.must_change_password) return <Navigate to="/change-password" replace />;
  if (user.mfa_required && !user.mfa_enabled) return <Navigate to="/mfa-setup" replace />;
  if (user.role === "super_admin" || user.role === "admin") return <Navigate to="/admin" replace />;
  if (user.role === "teacher") return <Navigate to="/teacher" replace />;
  return <Navigate to="/student" replace />;
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <AuthProvider>
            <BrowserRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/change-password" element={<ChangePasswordPage />} />
            <Route path="/mfa-setup" element={<MfaSetupPage standalone />} />
            <Route path="/" element={<HomeRedirect />} />

            <Route
              path="/admin/*"
              element={
                <RoleGuard allowed={["super_admin", "admin"]}>
                  <AppShell>
                    <AdminDashboardPage />
                  </AppShell>
                </RoleGuard>
              }
            />

            <Route
              path="/teacher"
              element={
                <RoleGuard allowed={["teacher", "super_admin"]}>
                  <AppShell>
                    <TeacherDashboardPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/teacher/groups/:groupId"
              element={
                <RoleGuard allowed={["teacher", "super_admin"]}>
                  <AppShell>
                    <GroupLessonBuilderPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/teacher/assignments/:assignmentId/submissions"
              element={
                <RoleGuard allowed={["teacher", "super_admin"]}>
                  <AppShell>
                    <SubmissionsReviewPage />
                  </AppShell>
                </RoleGuard>
              }
            />

            <Route
              path="/student"
              element={
                <RoleGuard allowed={["student"]}>
                  <AppShell>
                    <StudentDashboardPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/student/groups/:groupId"
              element={
                <RoleGuard allowed={["student"]}>
                  <AppShell>
                    <LessonPlayerPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/student/assignments/:assignmentId"
              element={
                <RoleGuard allowed={["student"]}>
                  <AppShell>
                    <AssignmentWorkspacePage />
                  </AppShell>
                </RoleGuard>
              }
            />

            <Route
              path="/courses"
              element={
                <RoleGuard allowed={["super_admin", "admin", "teacher"]}>
                  <AppShell>
                    <CoursesListPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/courses/:courseId"
              element={
                <RoleGuard allowed={["super_admin", "admin", "teacher"]}>
                  <AppShell>
                    <CourseDetailPage />
                  </AppShell>
                </RoleGuard>
              }
            />

            <Route
              path="/schedule"
              element={
                <RoleGuard allowed={["super_admin", "admin", "teacher", "student"]}>
                  <AppShell>
                    <SchedulePage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/requests"
              element={
                <RoleGuard allowed={["super_admin", "admin", "teacher", "student"]}>
                  <AppShell>
                    <RequestsPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/notifications"
              element={
                <RoleGuard allowed={["super_admin", "admin", "teacher", "student"]}>
                  <AppShell>
                    <NotificationsPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/analytics"
              element={
                <RoleGuard allowed={["super_admin", "admin", "teacher"]}>
                  <AppShell>
                    <PerformanceAnalyticsPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/templates"
              element={
                <RoleGuard allowed={["super_admin", "teacher"]}>
                  <AppShell>
                    <AssignmentTemplatesPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/quiz-bank"
              element={
                <RoleGuard allowed={["super_admin", "teacher"]}>
                  <AppShell>
                    <QuizBankPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/student/leaderboard"
              element={
                <RoleGuard allowed={["student"]}>
                  <AppShell>
                    <StudentLeaderboardPage />
                  </AppShell>
                </RoleGuard>
              }
            />

            <Route
              path="/security"
              element={
                <RoleGuard allowed={["super_admin", "admin", "teacher", "student"]}>
                  <AppShell>
                    <MfaSetupPage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/finance"
              element={
                <RoleGuard allowed={["super_admin", "admin"]}>
                  <AppShell>
                    <FinancePage />
                  </AppShell>
                </RoleGuard>
              }
            />
            <Route
              path="/audit-logs"
              element={
                <RoleGuard allowed={["super_admin"]}>
                  <AppShell>
                    <AuditLogsPage />
                  </AppShell>
                </RoleGuard>
              }
            />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
            </BrowserRouter>
          </AuthProvider>
        </ToastProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
};

export default App;
