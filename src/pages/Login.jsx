import React, {
  useState,
  useEffect
} from "react";
// import "../styles/login.scss";
import mainlogo from "../images/SM_Logo.png";
import { validateSignin } from "../utils/Validation/FormValidation";
import { LoginForm } from "../utils/Data/InitialValues";
import { sendRequest } from "../utils/Helpers/HelpersMethod";
import { CssChildTextField as CssTextField } from "../components/FormElements/TextfieldForm";
import { toast, ToastContainer } from 'react-toastify';
import { useLocation, useNavigate } from "react-router-dom";

const Login = () => {

  const navigate = useNavigate();
  const location = useLocation();
  const [data, setData] = useState(LoginForm);
  const [errors, setErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryUntil, setRetryUntil] = useState(0);
  const [retryAfter, setRetryAfter] = useState(0);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setData({ ...data, [name]: value });
  }

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting || retryAfter > 0) return;
    const validationErrors = validateSignin(data);
    const isValid = Object.keys(validationErrors).length === 0;
    setErrors(validationErrors);
    if (isValid) {
      setIsSubmitting(true);
      try {
        const res = await sendRequest("/user/sessions", "POST", data);
        if (res.success) {
          if (location.pathname === "/login") {
            navigate("/dashboard", { replace: true });
          } else {
            window.showman.authenticated();
          }
        } else {
          if (res.retryAfter > 0) {
            setRetryAfter(res.retryAfter);
            setRetryUntil(Date.now() + res.retryAfter * 1000);
          }
          toast.error(res.message, {
            position: "bottom-center",
            autoClose: 2000,
            hideProgressBar: false,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: false,
            theme: "colored",
          });
        }
      } catch (err) {
        toast.error(err.message || "Unable to log in", {
          position: "bottom-center",
          autoClose: 3000,
          theme: "colored",
        });
      } finally {
        setIsSubmitting(false);
      }
    }
  };

  useEffect(() => {
    if (!retryUntil) return;
    const timer = setInterval(() => {
      const seconds = Math.max(0, Math.ceil((retryUntil - Date.now()) / 1000));
      setRetryAfter(seconds);
      if (seconds === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [retryUntil]);

  return (
    <form onSubmit={handleSubmit} className="pt-12 flex flex-col w-2/3 items-center mx-auto">
      <ToastContainer />
        <div className="w-full mx-auto mb-5">
          <img src={mainlogo} alt="logo" className="w-100" />
        </div>
        <div className="w-full">
          <CssTextField
            name="username"
            label="Username"
            size="small"
            variant="outlined"
            margin="dense"
            autoFocus
            value={data.username}
            fullWidth
            onChange={handleChange}
            slotProps={{
              input: { style:{fontSize: "90%"} },
              inputLabel: { style:{fontSize: "90%", color: "#000"} }
            }}
            {...(errors.username && { error: true, helperText: errors.username })}
          />
          <CssTextField
            name="password"
            label="Password"
            size="small"
            variant="outlined"
            type="password"
            margin="dense"
            value={data.password}
            onChange={handleChange}
            fullWidth
            slotProps={{
              input: { style: { fontSize: "90%" } },
              inputLabel: { style: { fontSize: "90%", color: "#000" } }
            }}
            {...(errors.password && { error: true, helperText: errors.password })}
          />
        </div>
        <div className="flex justify-center mt-2">
          <button
            className="bg-rose-900 py-1 px-14 rounded-md text-md shadow-2xl border-2 border-black text-white cursor-pointer"
            type="submit"
            disabled={isSubmitting || retryAfter > 0}
          >{isSubmitting ? "Logging in..." : retryAfter > 0 ? `Retry in ${retryAfter}s` : "Login"}</button>
        </div>
    </form>
  )
}

export default Login;