import React from 'react';
import './App.css';
import {
  HashRouter as Router,
  Route,
  Routes,
  Navigate,
} from 'react-router-dom'
import { useEffect, useState } from 'react';
import './style/custom.css'
import Login from './pages/Login';
import Homepage from './pages/Homepage';
import Dashboard from './pages/Dashboard';
import Signup from './pages/Signup';
import Measurement from './pages/Measurement';
import Employee from './pages/Employee';
import Customer from './pages/Customer';
import Price from './pages/Price';
import Print from './pages/Print';
import BackupRestore from './pages/BackupRestore';
import { MeasurementProvider } from './components/context/MeasurementContext';
import {
  getAuthRole,
  hasAuthTokens,
  initializeAuthState,
  sendRequest,
} from './utils/Helpers/HelpersMethod';
import { toast } from 'react-toastify';

function ProtectedRoute({ children, adminOnly = false }) {
  const [authenticated, setAuthenticated] = useState(hasAuthTokens);
  const [role, setRole] = useState(getAuthRole);

  useEffect(() => {
    const handleAuthExpired = () => {
      setAuthenticated(false);
      window.showman.unauthenticated();
    };
    const handleAuthChanged = () => {
      setAuthenticated(hasAuthTokens());
      setRole(getAuthRole());
    };
    window.addEventListener("showman:auth-expired", handleAuthExpired);
    window.addEventListener("showman:auth-changed", handleAuthChanged);
    return () => {
      window.removeEventListener("showman:auth-expired", handleAuthExpired);
      window.removeEventListener("showman:auth-changed", handleAuthChanged);
    };
  }, []);

  useEffect(() => {
    if (!authenticated) {
      window.showman.unauthenticated();
    }
  }, [authenticated]);

  if (!authenticated) return <Navigate to="/login" replace />;
  if (adminOnly && role !== "admin") {
    return <p role="alert" className="m-8 text-red-950">Administrator access is required.</p>;
  }
  return children;
}

function App() {
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    let active = true;
    initializeAuthState().then(() => {
      if (active) setAuthReady(true);
    }).catch(error => {
      console.error('Unable to initialize secure authentication:', error);
      if (active) setAuthError(error.message);
    });
    const handleLogout = async () => {
      try {
        const response = await sendRequest('/user/sessions', 'DELETE');
        if (!response.success) {
          console.error("Unable to revoke the refresh session:", response.message);
          toast.error(response.message);
        }
      } catch (error) {
        console.error("Unable to sign out:", error);
        toast.error(error.message);
      } finally {
        if (!hasAuthTokens()) window.showman.unauthenticated();
      }
    };

    const unsubscribeLogout = window.showman.onLogout(handleLogout);
    return () => {
      active = false;
      unsubscribeLogout();
    };
  }, []);

  if (authError) {
    return (
      <div className="m-8 text-red-950">
        <p role="alert">Unable to initialize secure authentication: {authError}</p>
        <button onClick={() => window.location.reload()}>Retry</button>
      </div>
    );
  }
  if (!authReady) return <p role="status" className="m-8">Loading session...</p>;

  return (
    <React.Fragment>
      <Router>
        <Routes>
          <Route exact path="/" element={<Login />} />
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<ProtectedRoute><Signup /></ProtectedRoute>} />
          <Route path="/homepage" element={<ProtectedRoute><Homepage /></ProtectedRoute>} />
          <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
          <Route path="/employee" element={<ProtectedRoute><Employee /></ProtectedRoute>} />
          <Route path="/measurement" element={
            <ProtectedRoute>
              <MeasurementProvider>
                <Measurement />
              </MeasurementProvider>
            </ProtectedRoute>
          } />
          <Route path="/customer" element={<ProtectedRoute><Customer /></ProtectedRoute>} />
          <Route path="/price" element={<ProtectedRoute><Price /></ProtectedRoute>} />
          <Route path="/print" element={<ProtectedRoute><Print /></ProtectedRoute>} />
          <Route path="/backupandrestore" element={<ProtectedRoute adminOnly><BackupRestore /></ProtectedRoute>} />
        </Routes>
      </Router>
    </React.Fragment>
  )
}

export default App
