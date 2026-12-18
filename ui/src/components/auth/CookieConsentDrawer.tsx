import { useState } from "react";
import { Link } from "react-router-dom";
import { CookieIcon, InfoIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";

import {
    Accordion,
    AccordionContent,
    AccordionItem,
    AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
    Drawer,
    DrawerContent,
    DrawerDescription,
    DrawerFooter,
    DrawerHeader,
    DrawerTitle,
} from "@/components/ui/drawer";

const CONSENT_STORAGE_KEY = "labnexus-cookie-consent";

function hasCookieConsent(): boolean {
    return localStorage.getItem(CONSENT_STORAGE_KEY) !== null;
}

/**
 * POPIA cookie-consent notice shown as a non-modal, translucent bottom drawer.
 * The page behind stays visible; the drawer persists until consent is given
 * and is remembered in localStorage.
 */
export default function CookieConsentDrawer() {
    const [open, setOpen] = useState(() => !hasCookieConsent());

    const acceptCookies = () => {
        localStorage.setItem(CONSENT_STORAGE_KEY, new Date().toISOString());
        setOpen(false);
    };

    return (
        <Drawer open={open} onOpenChange={setOpen} modal={false} dismissible={false}>
            <DrawerContent className="bg-background/85 border-t shadow-2xl backdrop-blur-md">
                <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-col overflow-y-auto">
                    <DrawerHeader>
                        <DrawerTitle className="flex items-center justify-center gap-2 md:justify-start">
                            <CookieIcon className="text-primary size-5" />
                            Cookie Consent Required
                        </DrawerTitle>
                        <DrawerDescription>
                            In accordance with the Protection of Personal Information Act (POPIA)
                            of South Africa, LabNexus requires your consent before using strictly
                            necessary cookies to provide our services.
                        </DrawerDescription>
                    </DrawerHeader>

                    <div className="flex flex-col gap-4 px-4">
                        <Accordion type="multiple">
                            <AccordionItem value="cookies">
                                <AccordionTrigger>
                                    <span className="flex items-center gap-2">
                                        <InfoIcon className="text-muted-foreground size-4" />
                                        What are strictly necessary cookies?
                                    </span>
                                </AccordionTrigger>
                                <AccordionContent className="flex flex-col gap-3">
                                    <p>
                                        Strictly necessary cookies are essential for the website to
                                        function. LabNexus uses:
                                    </p>
                                    <ul className="ml-4 flex list-disc flex-col gap-1">
                                        <li>
                                            <strong>Session cookie</strong> — maintains your
                                            authenticated session
                                        </li>
                                        <li>
                                            <strong>Cookie consent</strong> — remembers this
                                            preference
                                        </li>
                                        <li>
                                            <strong>Theme preference</strong> — stores your display
                                            theme
                                        </li>
                                        <li>
                                            <strong>OAuth state</strong> — temporary security tokens
                                            for third-party login
                                        </li>
                                    </ul>
                                    <p className="text-muted-foreground">
                                        These cookies do not track you across other websites and are
                                        never used for marketing. You can inspect them at any time
                                        via your browser's developer tools (F12 → Application or
                                        Storage tab → Cookies).
                                    </p>
                                </AccordionContent>
                            </AccordionItem>

                            <AccordionItem value="oauth">
                                <AccordionTrigger>
                                    <span className="flex items-center gap-2">
                                        <InfoIcon className="text-muted-foreground size-4" />
                                        Third-party authentication (OAuth)
                                    </span>
                                </AccordionTrigger>
                                <AccordionContent className="flex flex-col gap-3">
                                    <Alert>
                                        <ShieldCheckIcon />
                                        <AlertTitle>Your data stays with LabNexus</AlertTitle>
                                        <AlertDescription>
                                            If you sign in via Google, Microsoft, or ORCID, the
                                            provider only learns that you have a LabNexus account.
                                            It never has access to any data you submit to LabNexus.
                                        </AlertDescription>
                                    </Alert>
                                    <p className="text-muted-foreground">
                                        These providers have their own privacy policies governing
                                        your authentication data — we encourage you to review them.
                                    </p>
                                </AccordionContent>
                            </AccordionItem>

                            <AccordionItem value="network">
                                <AccordionTrigger>
                                    <span className="flex items-center gap-2">
                                        <TriangleAlertIcon className="text-muted-foreground size-4" />
                                        Network infrastructure &amp; third-party disclaimer
                                    </span>
                                </AccordionTrigger>
                                <AccordionContent className="flex flex-col gap-3">
                                    <p>
                                        LabNexus cannot control and is not responsible for tracking
                                        or data collection by your Internet Service Provider, DNS
                                        servers, or other infrastructure providers, nor for security
                                        breaches within your own network. Verifying how personal
                                        information is handled at the network level is the
                                        responsibility of you and your providers.
                                    </p>
                                    <Alert>
                                        <InfoIcon />
                                        <AlertTitle>
                                            Your rights under South African law (PAIA)
                                        </AlertTitle>
                                        <AlertDescription>
                                            Under the Promotion of Access to Information Act you may
                                            request from private third parties their data
                                            collection, retention, and sharing practices — including
                                            how your ISP stores and processes your personal
                                            information.
                                        </AlertDescription>
                                    </Alert>
                                </AccordionContent>
                            </AccordionItem>
                        </Accordion>

                        <div className="text-muted-foreground text-sm">
                            <p className="text-foreground mb-1 font-medium">
                                By accepting, you acknowledge that:
                            </p>
                            <ul className="ml-4 flex list-disc flex-col gap-1">
                                <li>
                                    LabNexus uses strictly necessary cookies for authentication and
                                    functionality
                                </li>
                                <li>
                                    OAuth providers only see your LabNexus affiliation, not your
                                    submitted data
                                </li>
                                <li>
                                    LabNexus is not responsible for ISP, DNS, or
                                    infrastructure-level tracking
                                </li>
                                <li>Network security within your environment is your responsibility</li>
                            </ul>
                        </div>
                    </div>

                    <DrawerFooter>
                        <Button size="lg" onClick={acceptCookies}>
                            <ShieldCheckIcon />
                            I Accept Strictly Necessary Cookies
                        </Button>
                        <p className="text-muted-foreground text-center text-xs">
                            You must accept strictly necessary cookies to use LabNexus. See the{" "}
                            <Link
                                to="/eula"
                                className="underline underline-offset-4 hover:text-primary"
                            >
                                End-User License Agreement
                            </Link>{" "}
                            for details. For questions about our privacy practices, please
                            contact our data protection officer.
                        </p>
                    </DrawerFooter>
                </div>
            </DrawerContent>
        </Drawer>
    );
}
