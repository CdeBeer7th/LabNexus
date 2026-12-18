import { Link } from "react-router-dom";
import { LoginForm } from "../login-form";
import AuthPageLayout from "./AuthPageLayout";
import CookieConsentDrawer from "./CookieConsentDrawer";

export default function Login() {
    return (
        <AuthPageLayout>
            <LoginForm />
            <p className="text-muted-foreground text-center text-xs">
                By signing in, you agree to the{" "}
                <Link
                    to="/eula"
                    className="underline underline-offset-4 hover:text-primary"
                >
                    End-User License Agreement
                </Link>
                .
            </p>
            <CookieConsentDrawer />
        </AuthPageLayout>
    );
}
