import {
    AlertTriangle,
    ArrowRightLeft,
    Beaker,
    CheckCircle2,
    FlaskConical,
    Info,
    KeyRound,
    Link2,
    LayoutDashboard,
    Mail,
    PenLine,
    ShieldCheck,
    UserPlus,
    Users,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { DocSection, InlineCode, Link, Step, Steps, SubHeading } from "./shared";

export function DocsContent() {
    return (
        <div className="flex flex-col gap-16 pb-24">
            {/* Introduction ------------------------------------------------ */}
            <DocSection
                id="introduction"
                eyebrow="Overview"
                title="Introduction"
            >
                <p>
                    LabNexus is a laboratory information management system (LIMS) built
                    around the <strong className="text-foreground">EnzymeML</strong>{" "}
                    data standard for enzyme kinetics experiments. It gives a research
                    group a shared, real-time place to import raw instrument data or
                    existing EnzymeML documents, annotate the biology behind a
                    measurement — species, reactions, vessels, kinetic parameters — and
                    export the result in whatever format a downstream tool or
                    repository expects.
                </p>
                <p>
                    This page documents the realistic path a new user takes through the
                    application: creating an account, understanding what a workspace
                    is, moving data in and out, and the account-management surface
                    around all of that. It is organized so you can either read it start
                    to finish before your first session, or jump straight to the
                    section covering what you're stuck on via the sidebar.
                </p>
                <SubHeading>The ideal end-to-end flow</SubHeading>
                <p>
                    At a high level, this is the sequence a new user follows, and each
                    step links to the section that covers it in depth:
                </p>
                <Steps>
                    <Step n={1} title="Create an account">
                        <p>
                            Register with an email and password, or with an OAuth
                            provider (Google, Microsoft, or ORCID) if your lab already
                            uses one of those for identity. See{" "}
                            <Link to="#creating-an-account">Creating an account</Link>.
                        </p>
                    </Step>
                    <Step n={2} title="Verify your email">
                        <p>
                            Click the link sent to your inbox. Unverified accounts can
                            log in but are blocked from the API until verified. See{" "}
                            <Link to="#email-verification">Verifying your email</Link>.
                        </p>
                    </Step>
                    <Step n={3} title="Sign in and clear the CAPTCHA challenge">
                        <p>
                            A proof-of-work CAPTCHA runs on first sign-in and again if
                            your session looks anomalous later. See{" "}
                            <Link to="#signing-in">Signing in</Link>.
                        </p>
                    </Step>
                    <Step n={4} title="(Optional) Turn on two-factor authentication">
                        <p>
                            Recommended if your workspaces contain unpublished data. See{" "}
                            <Link to="#two-factor-auth">Two-factor authentication</Link>.
                        </p>
                    </Step>
                    <Step n={5} title="Create or join a workspace">
                        <p>
                            A workspace is the shared container for a project's files.
                            Create your own, or accept an email invitation to one a
                            colleague shared with you. See{" "}
                            <Link to="#workspaces">Workspaces</Link>.
                        </p>
                    </Step>
                    <Step n={6} title="Bring data in">
                        <p>
                            Upload an existing EnzymeML document (OMEX archive or JSON),
                            upload a raw plate-reader export, or start from a blank
                            EnzymeML v2 document. See{" "}
                            <Link to="#importing-data">Importing data</Link>.
                        </p>
                    </Step>
                    <Step n={7} title="Annotate on the Canvas">
                        <p>
                            Define vessels, species, reactions, kinetic equations and
                            parameters, and review measurements — collaboratively, in
                            real time, with anyone else who has the workspace open. See{" "}
                            <Link to="#canvas-editor">The Canvas editor</Link>.
                        </p>
                    </Step>
                    <Step n={8} title="Export, or upgrade v1 documents to v2">
                        <p>
                            Download the finished document as OMEX, YAML, JSON, JSON-LD,
                            or SBML XML for downstream tools — or, if you started from an
                            older EnzymeML v1 file, permanently upgrade it to v2 as a new
                            file. See <Link to="#exporting">Exporting documents</Link> and{" "}
                            <Link to="#converting">Upgrading v1 documents to v2</Link>.
                        </p>
                    </Step>
                    <Step n={9} title="Keep working">
                        <p>
                            Return via <strong className="text-foreground">My Files</strong>{" "}
                            to manage everything across workspaces, share workspaces with
                            collaborators, and adjust account settings as needed. See{" "}
                            <Link to="#managing-files">Managing your files</Link>.
                        </p>
                    </Step>
                </Steps>
            </DocSection>

            {/* Prerequisites ------------------------------------------------ */}
            <DocSection id="prerequisites" title="Prerequisites">
                <p>
                    LabNexus is a web application — there is nothing to install to use
                    it as an end user. Before you start, make sure you have:
                </p>
                <ul className="flex list-disc flex-col gap-2 pl-5">
                    <li>
                        A modern, evergreen browser (Chrome, Firefox, Safari, or Edge).
                        The editor uses WebSocket connections for live collaboration and
                        modern JS features that older browsers don't support.
                    </li>
                    <li>
                        An email address you can receive mail at — required to verify
                        your account and to receive workspace-share invitations and
                        password-reset links.
                    </li>
                    <li>
                        JavaScript and cookies enabled. Authentication uses an HTTP-only
                        session cookie; the app will not function with cookies blocked.
                    </li>
                    <li>
                        If your lab enforces an allow-list of accounts, an invitation or
                        pre-approval from an admin — see{" "}
                        <Link to="#admin-panel">Admin panel</Link>.
                    </li>
                </ul>
                <SubHeading>What you don't need</SubHeading>
                <p>
                    You do not need to install PyEnzyme, Python, or any EnzymeML
                    tooling locally to use LabNexus — the server handles parsing,
                    validation, and format conversion. Local tooling only becomes
                    relevant if you're consuming exported files programmatically
                    downstream.
                </p>
            </DocSection>

            {/* Creating an account ------------------------------------------ */}
            <DocSection id="creating-an-account" title="Creating an account">
                <p>
                    Open <InlineCode>/register</InlineCode> (linked from the{" "}
                    <strong className="text-foreground">Get Started</strong> button on
                    the landing page, or "Sign In → Create an account"). You have two
                    options:
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                    <Card>
                        <CardHeader>
                            <UserPlus className="text-primary size-5" />
                            <CardTitle className="text-base">Email and password</CardTitle>
                            <CardDescription>
                                Provide an email, display name, and a password (minimum 8
                                characters). A verification email is sent immediately.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                    <Card>
                        <CardHeader>
                            <Link2 className="text-primary size-5" />
                            <CardTitle className="text-base">OAuth sign-up</CardTitle>
                            <CardDescription>
                                Continue with Google, Microsoft, or ORCID. Your email is
                                confirmed by the provider, so no separate verification step
                                is needed.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                </div>
                <Alert>
                    <Info className="size-4" />
                    <AlertTitle>End-User License Agreement</AlertTitle>
                    <AlertDescription>
                        Registering (or signing in) means you accept the LabNexus{" "}
                        <Link to="/eula">End-User License Agreement</Link>, which governs
                        use of the hosted service.
                    </AlertDescription>
                </Alert>
                <p>
                    Registering does <strong className="text-foreground">not</strong>{" "}
                    automatically log you in for the email/password path — you're
                    redirected to sign in once your email is verified. OAuth sign-up
                    does establish a session immediately since the identity is already
                    confirmed by the provider.
                </p>
            </DocSection>

            {/* Email verification --------------------------------------------- */}
            <DocSection id="email-verification" title="Verifying your email">
                <p>
                    After registering with email and password, you'll receive a
                    verification email with a link to{" "}
                    <InlineCode>/verify/:token</InlineCode>. Click it to confirm the
                    account. If it expires or never arrives, use{" "}
                    <InlineCode>/verify/resend</InlineCode> to request a new one.
                </p>
                <Alert>
                    <Mail className="size-4" />
                    <AlertTitle>Didn't get the email?</AlertTitle>
                    <AlertDescription>
                        Check spam first. If it's still missing, use the resend page —
                        each request issues a fresh token and invalidates the previous
                        one.
                    </AlertDescription>
                </Alert>
                <p>
                    Once verification succeeds, you'll be offered a shortcut into{" "}
                    <InlineCode>/settings/mfa</InlineCode> to set up two-factor
                    authentication before your first real session. Since verifying
                    doesn't itself start a session, that shortcut routes you through
                    sign-in first if you aren't already logged in.
                </p>
            </DocSection>

            {/* Signing in ------------------------------------------------------ */}
            <DocSection id="signing-in" title="Signing in">
                <p>
                    Sign in at <InlineCode>/login</InlineCode> with your email and
                    password, or with whichever OAuth provider you registered with. A
                    successful sign-in sets an HTTP-only JWT session cookie valid for 12
                    hours.
                </p>
                <SubHeading>The CAPTCHA challenge</SubHeading>
                <p>
                    LabNexus uses a self-hosted, proof-of-work CAPTCHA (CapJS) rather
                    than an image-based one — it runs silently in your browser for a
                    second or two and doesn't require picking out traffic lights. You'll
                    encounter it in two places:
                </p>
                <ul className="flex list-disc flex-col gap-2 pl-5">
                    <li>
                        <strong className="text-foreground">Initial</strong> — on the
                        sign-in and registration forms themselves.
                    </li>
                    <li>
                        <strong className="text-foreground">Re-verification</strong> —
                        while using the app, if your apparent IP region changes or
                        certain rate thresholds are hit, the API starts returning a
                        challenge-required response and you're routed to a dedicated{" "}
                        <InlineCode>/reverify</InlineCode> page. Once cleared, you land
                        back exactly where you were.
                    </li>
                </ul>
                <p>
                    If two-factor authentication is enabled on your account, you'll be
                    prompted for your TOTP code (or an emailed one-time code) after your
                    password is accepted and before the session cookie is issued.
                </p>
            </DocSection>

            {/* Workspaces -------------------------------------------------------- */}
            <DocSection id="workspaces" eyebrow="Core concepts" title="Workspaces">
                <p>
                    A <strong className="text-foreground">workspace</strong> is the unit
                    of organization and sharing in LabNexus — every file you import or
                    create belongs to exactly one. Think of it as a project folder: one
                    workspace per experiment series, per publication, or per
                    collaboration, whatever grouping makes sense for your lab.
                </p>
                <SubHeading>Creating a workspace</SubHeading>
                <p>
                    From the dashboard sidebar, create a workspace either blank or with
                    an optional predefined time-series schema to speed up later data
                    entry. You become its owner.
                </p>
                <SubHeading>Sharing and access levels</SubHeading>
                <p>
                    Owners can invite collaborators by email from within a workspace.
                    The invitee receives a link to{" "}
                    <InlineCode>/workspaces/claim/:token</InlineCode>; accepting it
                    grants access at whichever level the owner chose:
                </p>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Access level</TableHead>
                            <TableHead>Can do</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        <TableRow>
                            <TableCell>
                                <Badge variant="secondary">View</Badge>
                            </TableCell>
                            <TableCell>
                                Open and inspect files on the Canvas; cannot import,
                                edit, delete, export-modify, or convert.
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>
                                <Badge variant="secondary">Edit</Badge>
                            </TableCell>
                            <TableCell>
                                Everything a viewer can, plus import new files, edit
                                existing ones, delete files, and convert v1 documents to
                                v2.
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>
                                <Badge>Owner</Badge>
                            </TableCell>
                            <TableCell>
                                Everything above, plus invite/revoke collaborators,
                                transfer ownership, and delete the workspace itself.
                            </TableCell>
                        </TableRow>
                    </TableBody>
                </Table>
                <p>
                    Owners can revoke a collaborator's access at any time. If your own
                    access to a workspace is view-only, the dashboard automatically
                    keeps you off the Import and Convert pages and routes you to the
                    Canvas instead.
                </p>
                <Alert>
                    <Users className="size-4" />
                    <AlertTitle>No account yet?</AlertTitle>
                    <AlertDescription>
                        If your lab has anonymous access enabled, collaborators without
                        an account can still be granted limited read access to public
                        search endpoints. See{" "}
                        <Link to="#anonymous-access">Anonymous access</Link>.
                    </AlertDescription>
                </Alert>
            </DocSection>

            {/* EnzymeML model ----------------------------------------------------- */}
            <DocSection id="enzymeml-model" title="The EnzymeML document model">
                <p>
                    Every file you work with in the Canvas is an{" "}
                    <strong className="text-foreground">EnzymeML document</strong>: a
                    structured description of an enzyme kinetics experiment. The
                    building blocks you'll annotate are:
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                    <Card>
                        <CardHeader>
                            <Beaker className="text-primary size-5" />
                            <CardTitle className="text-base">Vessels</CardTitle>
                            <CardDescription>
                                The physical container a reaction takes place in (well,
                                tube, flask) with a volume and unit.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                    <Card>
                        <CardHeader>
                            <FlaskConical className="text-primary size-5" />
                            <CardTitle className="text-base">
                                Species — small molecules, proteins, complexes
                            </CardTitle>
                            <CardDescription>
                                The chemical entities involved: substrates, products,
                                enzymes, and any complexes between them.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                    <Card>
                        <CardHeader>
                            <ArrowRightLeft className="text-primary size-5" />
                            <CardTitle className="text-base">Reactions</CardTitle>
                            <CardDescription>
                                Reactants, products, and modifiers linked by a kinetic
                                equation and its parameters.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                    <Card>
                        <CardHeader>
                            <PenLine className="text-primary size-5" />
                            <CardTitle className="text-base">Measurements</CardTitle>
                            <CardDescription>
                                Time-series or endpoint data for each species —
                                concentration, absorbance, or fluorescence over time.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                </div>
                <SubHeading>Two document versions: v1 and v2</SubHeading>
                <p>
                    EnzymeML has two schema generations in active use. LabNexus reads
                    and edits both in the same Canvas, but they differ structurally:
                </p>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Aspect</TableHead>
                            <TableHead>v1</TableHead>
                            <TableHead>v2</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        <TableRow>
                            <TableCell>Collections</TableCell>
                            <TableCell>
                                Dict-keyed (<InlineCode>vessel_dict</InlineCode>,{" "}
                                <InlineCode>protein_dict</InlineCode>, …)
                            </TableCell>
                            <TableCell>
                                Arrays (<InlineCode>vessels[]</InlineCode>,{" "}
                                <InlineCode>proteins[]</InlineCode>, …)
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>Replicates</TableCell>
                            <TableCell>Multiple replicates per measurement</TableCell>
                            <TableCell>
                                One series per species per measurement (replicates
                                expand into separate measurements)
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>Required fields</TableCell>
                            <TableCell>Vessel assignment and creator optional</TableCell>
                            <TableCell>
                                Every species needs a vessel; at least one creator with
                                name and email is required
                            </TableCell>
                        </TableRow>
                    </TableBody>
                </Table>
                <p>
                    You don't need to choose a version up front — it's determined by
                    how a document was created or which file you uploaded (see{" "}
                    <Link to="#importing-data">Importing data</Link>). If you're
                    starting fresh, new blank documents are created as v2. If you
                    inherited a v1 file and want to modernize it permanently, see{" "}
                    <Link to="#converting">Upgrading v1 documents to v2</Link>.
                </p>
            </DocSection>

            {/* Importing data ------------------------------------------------------ */}
            <DocSection id="importing-data" eyebrow="Working with data" title="Importing data">
                <p>
                    From an open workspace, go to{" "}
                    <strong className="text-foreground">Import</strong> in the
                    dashboard sidebar. There are four broad categories of import,
                    surfaced as tabs:
                </p>
                <SubHeading>1. Existing EnzymeML documents</SubHeading>
                <ul className="flex list-disc flex-col gap-2 pl-5">
                    <li>
                        <strong className="text-foreground">OMEX archive</strong> (
                        <InlineCode>.omex</InlineCode>) — a COMBINE archive bundling the
                        document with supporting files. Parsed with PyEnzyme's v1
                        parser regardless of the document's original version.
                    </li>
                    <li>
                        <strong className="text-foreground">EnzymeML JSON (v1)</strong>{" "}
                        — a full v1 document dump.
                    </li>
                    <li>
                        <strong className="text-foreground">EnzymeML JSON (v2)</strong>{" "}
                        — validated client-side against the v2 JSON schema (and,
                        optionally, JSON-LD expansion) before upload, then re-validated
                        server-side by PyEnzyme's v2 parser.
                    </li>
                </ul>
                <SubHeading>2. Raw instrument exports</SubHeading>
                <p>
                    Upload a plate-reader spreadsheet directly — LabNexus parses it into
                    a structured, per-well representation you can inspect and later
                    turn into EnzymeML measurements. See{" "}
                    <Link to="#file-formats">Supported file formats</Link> for the
                    full instrument list.
                </p>
                <SubHeading>3. Opentrons protocols</SubHeading>
                <p>
                    Upload a Python protocol for the OT-2 or Flex, or a Protocol
                    Designer JSON file. LabNexus runs it in the Opentrons simulator,
                    tells you whether it is valid, and shows its liquids, deck and the
                    final contents of each well. Create a v2 document from it here, or
                    choose <strong className="text-foreground">From protocol</strong>{" "}
                    on the Canvas to add to an open document. You choose whether to add
                    vessels, species, measurements or a combination, and whether each
                    liquid is a new species or one the document already has. Names are
                    suggested from the protocol and can be changed. Enter stock
                    concentrations to have the initial concentrations calculated.
                </p>
                <SubHeading>4. Start blank</SubHeading>
                <p>
                    Create an empty EnzymeML v2 document skeleton directly in the
                    workspace and build it up entirely on the Canvas — useful when
                    there's no source file at all yet, just a plan for the experiment.
                </p>
                <Alert>
                    <CheckCircle2 className="size-4" />
                    <AlertTitle>Validation happens before you leave this page</AlertTitle>
                    <AlertDescription>
                        Uploads are checked for structural validity immediately;
                        problems are reported inline rather than surfacing later while
                        you're mid-edit on the Canvas.
                    </AlertDescription>
                </Alert>
            </DocSection>

            {/* Canvas editor ---------------------------------------------------------- */}
            <DocSection id="canvas-editor" title="The Canvas editor">
                <p>
                    The Canvas is where you annotate an imported (or blank) document.
                    Open a file from a workspace's file list to load it. Everything you
                    do here is saved automatically and — if a colleague has the same
                    file open — broadcast to them live over a WebSocket connection, with
                    no manual save step and no "someone else is editing this" lock-out.
                </p>
                <SubHeading>What you can do on the Canvas</SubHeading>
                <ul className="flex list-disc flex-col gap-2 pl-5">
                    <li>Add, edit, and delete vessels, species, and reactions.</li>
                    <li>
                        Write kinetic equations for a reaction; undeclared symbols in an
                        equation are automatically detected and turned into matching
                        parameters for you.
                    </li>
                    <li>
                        Inspect measurement data as charts, with unit conversion handled
                        automatically.
                    </li>
                    <li>
                        See how many collaborators currently have the file open (a live
                        viewer count).
                    </li>
                    <li>
                        Undo recent changes — granular entity edits keep history so a
                        mistaken delete or edit can be reversed without reloading the
                        whole document.
                    </li>
                </ul>
                <SubHeading>Deletion and linked data</SubHeading>
                <p>
                    Deleting a species or reaction that's referenced elsewhere (a
                    measurement, an equation) is guarded — you'll be warned about what
                    else would be affected before it's removed, rather than silently
                    orphaning references.
                </p>
            </DocSection>

            {/* Exporting ------------------------------------------------------------------ */}
            <DocSection id="exporting" title="Exporting documents">
                <p>
                    From <strong className="text-foreground">Export</strong> in the
                    dashboard sidebar, pick a file and a format, then download it. Every
                    export is generated fresh from the current state of the document —
                    there's no separate "publish" step.
                </p>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Format</TableHead>
                            <TableHead>Best for</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        <TableRow>
                            <TableCell className="font-medium">OMEX Archive</TableCell>
                            <TableCell>
                                Sharing, repository submission, and long-term archiving —
                                bundles the document with any supporting data files.
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">Full YAML</TableCell>
                            <TableCell>
                                Manual inspection and diffing alongside analysis code in
                                version control.
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">Minimal YAML</TableCell>
                            <TableCell>
                                Sharing an experimental design or protocol schema without
                                bulk measurement data (species, vessels, and reactions
                                only).
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">JSON</TableCell>
                            <TableCell>
                                Programmatic processing, REST consumption, and downstream
                                tooling.
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">JSON-LD</TableCell>
                            <TableCell>
                                RDF / semantic-web interop and repositories that consume
                                linked data — the recommended v2 format, regenerated fresh
                                with complete identifiers.
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">SBML XML</TableCell>
                            <TableCell>
                                Tools and workflows that require standard SBML Level 3
                                models.
                            </TableCell>
                        </TableRow>
                    </TableBody>
                </Table>
            </DocSection>

            {/* Converting ----------------------------------------------------------------- */}
            <DocSection id="converting" title="Upgrading v1 documents to v2">
                <p>
                    Editing a v1 document in the Canvas never changes what's stored — a
                    v1 file stays v1 until you explicitly upgrade it. The{" "}
                    <strong className="text-foreground">Convert</strong> page builds a
                    real, standalone v2 document from a v1 source and saves it as a{" "}
                    <strong className="text-foreground">new file</strong>, leaving the
                    original untouched. Run it as often as you like; nothing is
                    destructive.
                </p>
                <SubHeading>Before you can convert</SubHeading>
                <p>
                    v2 requires two things v1 doesn't guarantee. The Convert page walks
                    you through fixing whichever apply to your document, and the
                    Convert button stays disabled until they're resolved:
                </p>
                <ul className="flex list-disc flex-col gap-2 pl-5">
                    <li>
                        Every protein, small molecule, and complex needs a vessel
                        assignment — the page lets you assign an existing vessel or
                        create a new one, including a "fix everything unassigned at
                        once" shortcut.
                    </li>
                    <li>
                        The document needs at least one creator with a first name, last
                        name, and email — filled in directly on the page if missing.
                    </li>
                </ul>
                <SubHeading>What happens automatically</SubHeading>
                <p>
                    Once prerequisites are clear, conversion handles the structural
                    differences for you: replicate expansion (each extra replicate
                    becomes its own measurement so no data point is lost), unit
                    carry-over, and consolidation of v1's per-reaction inline
                    parameters into v2's single top-level parameter list.
                </p>
                <p>
                    The result is validated twice — once in your browser against the v2
                    schema before anything is sent, and again on the server — so a
                    conversion either fully succeeds or reports specific issues, never a
                    partially-written file.
                </p>
            </DocSection>

            {/* Managing files ----------------------------------------------------------------- */}
            <DocSection id="managing-files" title="Managing your files">
                <p>
                    <strong className="text-foreground">My Files</strong> in the
                    dashboard sidebar lists every file you have access to across all
                    your workspaces in one place, rather than switching workspaces one
                    at a time. From here you can open a file on the Canvas, rename or
                    delete it (edit access required), review its version history if
                    granular edits have been made, and inspect raw spectrometer uploads
                    and Opentrons protocols via their summary views.
                </p>
                <Alert>
                    <ShieldCheck className="size-4" />
                    <AlertTitle>Deletion follows workspace access</AlertTitle>
                    <AlertDescription>
                        Deleting a file requires edit access to the workspace it lives
                        in — the same permission that governs importing and editing.
                    </AlertDescription>
                </Alert>
            </DocSection>

            {/* Profile & settings -------------------------------------------------------------- */}
            <DocSection id="profile-settings" eyebrow="Account & security" title="Profile & settings">
                <p>
                    Reach account settings from the avatar menu, top right. Each tab is
                    a real, bookmarkable route under <InlineCode>/settings/:tab</InlineCode>.
                </p>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Tab</TableHead>
                            <TableHead>What it controls</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        <TableRow>
                            <TableCell className="font-medium">Profile</TableCell>
                            <TableCell>Display name.</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">Account</TableCell>
                            <TableCell>
                                Your email address and verification status (read-only —
                                contact an admin to change it or delete your account).
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">Security</TableCell>
                            <TableCell>
                                Change your password. New passwords must be 8–128
                                characters, use at least three of lowercase,
                                uppercase, digits and symbols, contain at least five
                                different characters, and not be derived from your
                                email address or a common word or keyboard pattern.
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">Two-Factor Auth</TableCell>
                            <TableCell>
                                See <Link to="#two-factor-auth">Two-factor authentication</Link>.
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">Connected</TableCell>
                            <TableCell>
                                See <Link to="#connected-accounts">Connected accounts</Link>.
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">Appearance</TableCell>
                            <TableCell>Light, dark, or system theme.</TableCell>
                        </TableRow>
                    </TableBody>
                </Table>
            </DocSection>

            {/* Two-factor auth ------------------------------------------------------------------- */}
            <DocSection id="two-factor-auth" title="Two-factor authentication">
                <p>
                    Enable a second factor from{" "}
                    <InlineCode>/settings/mfa</InlineCode> — either an authenticator app
                    (TOTP) or an emailed one-time code. Once enabled, sign-in requires
                    your password plus a current code from your chosen method.
                </p>
                <Alert>
                    <KeyRound className="size-4" />
                    <AlertTitle>Save your backup codes</AlertTitle>
                    <AlertDescription>
                        Enabling TOTP generates one-time backup codes for recovering
                        access if you lose your authenticator device. Store them
                        somewhere safe — they're shown once.
                    </AlertDescription>
                </Alert>
                <p>
                    You'll be offered a shortcut to this page right after your first
                    email verification succeeds — a good moment to set it up before you
                    have anything valuable in a workspace yet.
                </p>
            </DocSection>

            {/* Connected accounts --------------------------------------------------------------- */}
            <DocSection id="connected-accounts" title="Connected accounts">
                <p>
                    Link or unlink OAuth providers from{" "}
                    <InlineCode>/settings/connected</InlineCode>. Only providers your
                    LabNexus instance has configured are shown (typically Google,
                    Microsoft, and ORCID). Linking a second provider lets you sign in
                    either way; you can't unlink your last remaining sign-in method
                    unless you also have a password set, so you're never locked out of
                    your own account.
                </p>
            </DocSection>

            {/* Admin panel ------------------------------------------------------------------------- */}
            <DocSection id="admin-panel" eyebrow="Administration" title="Admin panel">
                <p>
                    Visible only to admins (users with <InlineCode>is_superuser</InlineCode>)
                    at <InlineCode>/admin</InlineCode>. The first user created from the
                    server's bootstrap admin credentials is promoted automatically on an
                    empty database; from there, admins can promote others.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                    <Card>
                        <CardHeader>
                            <CardTitle className="text-base">Public API toggle</CardTitle>
                            <CardDescription>
                                Turn anonymous access to public search endpoints on or off
                                instance-wide.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                    <Card>
                        <CardHeader>
                            <CardTitle className="text-base">User directory</CardTitle>
                            <CardDescription>
                                Search users, view session history, send password resets,
                                set passwords directly, promote/demote admins, or delete
                                accounts.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                    <Card>
                        <CardHeader>
                            <CardTitle className="text-base">Workspace management</CardTitle>
                            <CardDescription>
                                View any user's owned workspaces and transfer ownership
                                between accounts — useful when someone leaves the lab.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                    <Card>
                        <CardHeader>
                            <CardTitle className="text-base">Anonymous access requests</CardTitle>
                            <CardDescription>
                                Approve or deny pending requests for anonymous API access.
                            </CardDescription>
                        </CardHeader>
                    </Card>
                </div>
            </DocSection>

            {/* Anonymous access ------------------------------------------------------------------------ */}
            <DocSection id="anonymous-access" title="Anonymous access">
                <p>
                    When an instance admin has anonymous access enabled, someone without
                    an account can request limited, read-only access to public search
                    endpoints (compound and protein lookups) — not to any workspace
                    data. The flow: request access, wait for an admin to approve or deny
                    it (an email notifies the admin), then poll for status and activate
                    the granted token. The token is bound to the requester's IP address.
                </p>
                <Alert variant="destructive">
                    <AlertTriangle className="size-4" />
                    <AlertTitle>Not a substitute for an account</AlertTitle>
                    <AlertDescription>
                        Anonymous access never grants visibility into workspaces, files,
                        or any other user's data — it's scoped strictly to the public
                        search endpoints.
                    </AlertDescription>
                </Alert>
            </DocSection>

            {/* File formats ----------------------------------------------------------------------------- */}
            <DocSection id="file-formats" eyebrow="Reference" title="Supported file formats">
                <SubHeading>EnzymeML documents</SubHeading>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Format</TableHead>
                            <TableHead>Direction</TableHead>
                            <TableHead>Notes</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        <TableRow>
                            <TableCell className="font-medium">OMEX (.omex)</TableCell>
                            <TableCell>Import &amp; export</TableCell>
                            <TableCell>Parsed as v1 on upload regardless of source version.</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">EnzymeML JSON (v1)</TableCell>
                            <TableCell>Import</TableCell>
                            <TableCell>Full v1 document dump.</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">EnzymeML JSON (v2)</TableCell>
                            <TableCell>Import &amp; export</TableCell>
                            <TableCell>Validated client- and server-side against the v2 schema.</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">JSON-LD</TableCell>
                            <TableCell>Export</TableCell>
                            <TableCell>Full linked-data scaffolding, regenerated fresh.</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">YAML (full / minimal)</TableCell>
                            <TableCell>Export</TableCell>
                            <TableCell>Human-readable; minimal omits time-series data.</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell className="font-medium">SBML XML</TableCell>
                            <TableCell>Export</TableCell>
                            <TableCell>SBML Level 3.</TableCell>
                        </TableRow>
                    </TableBody>
                </Table>
                <SubHeading>Plate reader / spectrometer instruments</SubHeading>
                <p>
                    Raw instrument spreadsheets can be uploaded directly from the Import
                    page; LabNexus normalizes them into a common structured format
                    before display.
                </p>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Instrument</TableHead>
                            <TableHead>File type</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        <TableRow>
                            <TableCell>Thermo Fisher Multiskan SkyHigh</TableCell>
                            <TableCell>SkanIt .xlsx (kinetic + endpoint)</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>Tecan Spark / SparkControl</TableCell>
                            <TableCell>SparkControl .xlsx (kinetic + endpoint)</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>Tecan Magellan</TableCell>
                            <TableCell>Magellan .xlsx (long-format endpoint, grid-format kinetic)</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>Molecular Devices SpectraMax 190</TableCell>
                            <TableCell>SoftMax Pro Classic .txt (kinetic)</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>Agilent BioTek Epoch 2</TableCell>
                            <TableCell>Gen5 .xlsx (kinetic)</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>Thermo Multiskan Spectrum 1500</TableCell>
                            <TableCell>.txt (multi-wavelength)</TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell>BMG Labtech SPECTROStar Nano</TableCell>
                            <TableCell>
                                <Badge variant="outline">Not yet supported</Badge>
                            </TableCell>
                        </TableRow>
                    </TableBody>
                </Table>
            </DocSection>

            {/* FAQ --------------------------------------------------------------------------------------------- */}
            <DocSection id="faq" title="Frequently asked questions">
                <div className="flex flex-col gap-6">
                    <div>
                        <SubHeading>
                            Why am I being asked to solve a CAPTCHA again mid-session?
                        </SubHeading>
                        <p>
                            LabNexus periodically re-checks that you're a human,
                            especially if your apparent network location changes. It's
                            silent (no puzzle to solve) and takes a moment; you're
                            returned to exactly where you were once it clears.
                        </p>
                    </div>
                    <Separator />
                    <div>
                        <SubHeading>
                            I only have view access to a workspace — why can't I import
                            or convert files?
                        </SubHeading>
                        <p>
                            Import and Convert both write new data into a workspace, so
                            they require edit access. Ask the workspace owner to upgrade
                            your access if you need to contribute data, not just review
                            it.
                        </p>
                    </div>
                    <Separator />
                    <div>
                        <SubHeading>Will editing a v1 file change it into v2?</SubHeading>
                        <p>
                            No. The Canvas can display and edit v1 documents without
                            altering their format. Only the explicit Convert action
                            creates a v2 copy, and it always saves that copy as a new
                            file, never overwriting the original.
                        </p>
                    </div>
                    <Separator />
                    <div>
                        <SubHeading>
                            Can two people edit the same file at once?
                        </SubHeading>
                        <p>
                            Yes — the Canvas broadcasts changes over a live WebSocket
                            connection to everyone else with that file open, and shows a
                            live viewer count.
                        </p>
                    </div>
                    <Separator />
                    <div>
                        <SubHeading>I lost access to my two-factor device.</SubHeading>
                        <p>
                            Use a saved backup code to sign in, then generate a fresh
                            set from <InlineCode>/settings/mfa</InlineCode>. Without a
                            backup code, an admin can reset your account from the{" "}
                            <Link to="#admin-panel">admin panel</Link>.
                        </p>
                    </div>
                </div>
            </DocSection>

            <div className="flex items-start gap-3 rounded-lg border p-4">
                <LayoutDashboard className="text-primary mt-0.5 size-5 shrink-0" />
                <div className="flex flex-col gap-1">
                    <p className="text-foreground text-sm font-medium">
                        Ready to get started?
                    </p>
                    <p className="text-muted-foreground text-sm">
                        Head to <Link to="/dash">your dashboard</Link> to create a
                        workspace and import your first document, or check the{" "}
                        <Link to="/refs">reference tools</Link> for compound and protein
                        lookups.
                    </p>
                </div>
            </div>
        </div>
    );
}
