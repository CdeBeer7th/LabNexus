import { SignupForm } from "../signup-form";
import AuthPageLayout from "./AuthPageLayout";

export default function Register() {
    return (
        <AuthPageLayout>
            <SignupForm />
        </AuthPageLayout>
    );
}
