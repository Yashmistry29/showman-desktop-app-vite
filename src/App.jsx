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
  clearAuthTokens,
  hasAuthTokens,
  sendRequest,
} from './utils/Helpers/HelpersMethod';

const ipcRenderer = window.require("electron").ipcRenderer;

function ProtectedRoute({ children }) {
  const [authenticated, setAuthenticated] = useState(hasAuthTokens);

  useEffect(() => {
    const handleAuthExpired = () => {
      setAuthenticated(false);
      ipcRenderer.send('Unauthenticated');
    };
    window.addEventListener("showman:auth-expired", handleAuthExpired);
    return () => window.removeEventListener("showman:auth-expired", handleAuthExpired);
  }, []);

  useEffect(() => {
    if (!authenticated) {
      ipcRenderer.send('Unauthenticated');
    }
  }, [authenticated]);

  return authenticated ? children : <Navigate to="/login" replace />;
}

function App() {
  useEffect(() => {
    const handleLogout = async () => {
      try {
        const refreshToken = localStorage.getItem("showmanRefreshToken");
        const response = await sendRequest('/user/sessions', 'DELETE', {
          refreshToken,
        });
        if (!response.success) {
          console.error("Unable to revoke the refresh session:", response.message);
        }
      } catch (error) {
        console.error("Unable to contact the server to sign out:", error);
      } finally {
        clearAuthTokens();
        ipcRenderer.send('Unauthenticated');
      }
    };

    ipcRenderer.on('Logout', handleLogout);
    return () => ipcRenderer.removeListener('Logout', handleLogout);
  }, []);

  return (
    <React.Fragment>
      <Router>
        <Routes>
          <Route exact path="/" element={<Login />} />
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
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
          <Route path="/backupandrestore" element={<ProtectedRoute><BackupRestore /></ProtectedRoute>} />
        </Routes>
      </Router>
    </React.Fragment>
  )
}

export default App
