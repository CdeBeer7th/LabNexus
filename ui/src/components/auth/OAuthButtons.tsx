import { Button } from "@/components/ui/button";
import { Field, FieldSeparator } from "@/components/ui/field";
import { useAuth } from "@/contexts/auth-context";

const PROVIDERS = [
    // {
    //     name: "apple",
    //     label: "Apple",
    //     icon: (
    //         <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
    //             <path
    //                 d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"
    //                 fill="currentColor"
    //             />
    //         </svg>
    //     ),
    // },
    {
        name: "google",
        label: "Google",
        icon: (
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                <path
                    d="M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z"
                    fill="currentColor"
                />
            </svg>
        ),
    },
    {
        name: "microsoft",
        label: "Microsoft",
        icon: (
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                <path
                    d="M0 0h11.5v11.5H0zm12.5 0H24v11.5H12.5zM0 12.5h11.5V24H0zm12.5 0H24V24H12.5z"
                    fill="currentColor"
                />
            </svg>
        ),
    },
    {
        name: "orcid",
        label: "ORCID",
        icon: (
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                <path
                    d="M12 0C5.372 0 0 5.372 0 12s5.372 12 12 12 12-5.372 12-12S18.628 0 12 0zM7.369 4.378a.87.87 0 1 1 0 1.74.87.87 0 0 1 0-1.74zm-.78 3.482h1.56v11.27H6.59zm3.77 0h4.22c3.556 0 5.573 2.466 5.573 5.636 0 3.168-2.017 5.635-5.572 5.635h-4.22zm1.56 1.352v8.566h2.56c2.858 0 4.112-1.944 4.112-4.283s-1.254-4.283-4.112-4.283z"
                    fill="currentColor"
                />
            </svg>
        ),
    },
] as const;

interface OAuthButtonsProps {
    action?: "sign in" | "sign up";
    separator?: string;
}

export function OAuthButtons({
    action = "sign in",
    separator = "Or continue with",
}: OAuthButtonsProps) {
    const { loginWithOAuth } = useAuth();

    const onOAuthLogin = (provider: string) => {
        localStorage.setItem("lastProvider", provider);
        loginWithOAuth(provider);
    };

    return (
        <>
            <Field>
                {PROVIDERS.map((p) => (
                    <Button
                        key={p.name}
                        variant="outline"
                        className="bg-raised h-10 w-full"
                        type="button"
                        onClick={() => onOAuthLogin(p.name)}
                    >
                        {p.icon}
                        {action === "sign in"
                            ? `Sign in with ${p.label}`
                            : `Sign up with ${p.label}`}
                    </Button>
                ))}
            </Field>

            <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">
                {separator}
            </FieldSeparator>
        </>
    );
}
