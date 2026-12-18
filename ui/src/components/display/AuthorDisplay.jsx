import React, { memo } from "react";
import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Accordion,
    AccordionItem,
    AccordionTrigger,
    AccordionContent,
} from "@/components/ui/accordion";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
} from "@/components/ui/table";

const DetailRow = ({ label, children }) => (
    <TableRow>
        <TableHead className="w-40 font-medium">{label}</TableHead>
        <TableCell className="break-words whitespace-normal">{children}</TableCell>
    </TableRow>
);
/** Normalise an array or object into [id, item] pairs. */
const toEntries = (data) =>
    Array.isArray(data)
        ? data.map((item) => [item.id, item])
        : data && typeof data === "object"
          ? Object.entries(data)
          : [];

/** Build an id→item lookup map from an array or plain object. */
const toMap = (data) =>
    Array.isArray(data)
        ? Object.fromEntries(data.map((item) => [item.id, item]))
        : data && typeof data === "object"
          ? data
          : {};

/** @type {import("react").FC<any>} */
const AuthorDisplay = memo(({ authorData, onEditAuthor, onDeleteAuthor, readOnly }) => {
    if (!authorData || Object.keys(authorData).length === 0) {
        return (
            <p className="text-sm text-muted-foreground">No authors found.</p>
        );
    }

    return (
        <Accordion type="multiple" className="min-w-0 overflow-hidden rounded-lg border">
            {Object.entries(authorData).map(([id, author]) => (
                <AccordionItem key={id} value={id}>
                    <AccordionTrigger className="bg-muted/40 border-b px-4 py-3 text-left hover:no-underline">
                        <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1 pr-2">
                            <span className="text-base font-medium break-words">
                                {author.given_name ?? "-"} {author.family_name ?? ""}
                            </span>
                            {/* v2 creators have no id field — only v1 authors get a badge */}
                            {author.id != null && (
                                <Badge variant="outline" className="text-xs max-w-full break-all shrink">
                                    {author.id}
                                </Badge>
                            )}
                        </div>
                    </AccordionTrigger>
                    <AccordionContent className="bg-card px-4">
                        <Table>
                            <TableBody>
                                <DetailRow label="Given Name">
                                    {author.given_name ?? "-"}
                                </DetailRow>
                                <DetailRow label="Family Name">
                                    {author.family_name ?? "-"}
                                </DetailRow>
                                <DetailRow label="Email">
                                    {author.mail ? (
                                        <a
                                            href={`mailto:${author.mail}`}
                                            className="text-primary hover:underline inline-flex items-center gap-1"
                                        >
                                            {author.mail} <ExternalLink className="size-3" />
                                        </a>
                                    ) : (
                                        "-"
                                    )}
                                </DetailRow>
                                <DetailRow label="URI">
                                    {author.uri?.length > 0 ? (
                                        <div className="flex flex-col gap-1">
                                            {author.uri.map((uri, i) => (
                                                <a
                                                    key={i}
                                                    href={uri}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-primary hover:underline inline-flex items-center gap-1 break-all"
                                                >
                                                    {uri} <ExternalLink className="size-3 shrink-0" />
                                                </a>
                                            ))}
                                        </div>
                                    ) : (
                                        "-"
                                    )}
                                </DetailRow>
                            </TableBody>
                        </Table>

                        {!readOnly && (
                            <div className="flex flex-wrap mt-6 border-t pt-6 gap-2 justify-end">
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => onEditAuthor(id)}
                                >
                                    Edit
                                </Button>
                                <Button
                                    variant="destructive"
                                    size="sm"
                                    onClick={() => onDeleteAuthor(id)}
                                >
                                    Delete
                                </Button>
                            </div>
                        )}
                    </AccordionContent>
                </AccordionItem>
            ))}
        </Accordion>
    );
});

export default AuthorDisplay;
