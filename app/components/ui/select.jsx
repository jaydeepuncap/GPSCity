import React from 'react';
import PropTypes from 'prop-types';

/* ================================
    SELECT
================================ */

// Polaris' <s-option> can't take an empty value: React leaves the `value`
// attribute off for "", so once another option is picked the empty one
// ("Select…", "Fixed quantity", …) can't be chosen again. Empty values go to
// Polaris as this placeholder and come back as "" in onChange / onInput.
const EMPTY = '__uq_empty_option__';
const toDom = (v) => (v === '' ? EMPTY : v);

/** Hand the caller an event whose target.value is "" for the empty option. */
const withEmptyValue = (handler) =>
    handler &&
    ((e) => {
        const el = e?.target ?? e?.currentTarget;
        if (!el || el.value !== EMPTY) return handler(e);
        const target = new Proxy(el, {
            get: (o, k) => (k === 'value' ? '' : typeof o[k] === 'function' ? o[k].bind(o) : o[k]),
        });
        return handler(
            new Proxy(e, {
                get: (o, k) => (k === 'target' || k === 'currentTarget' ? target : typeof o[k] === 'function' ? o[k].bind(o) : o[k]),
            }),
        );
    });

const Select = ({
    label,
    name,
    icon,
    placeholder,
    details,
    disabled,
    required,
    error,
    value,
    labelAccessibilityVisibility,
    children,
    onChange,
    onInput,
    options = [],
    ...rest
}) => {
    // Only when an option really is "" — a bare "" value (no such option) stays as it was.
    const hasEmpty = (options || []).some((o) =>
        Array.isArray(o.options) ? o.options.some((c) => c.value === '') : o.value === '',
    );
    return (
        <s-select
            label={label}
            name={name}
            icon={icon}
            placeholder={placeholder}
            details={details}
            disabled={disabled}
            required={required}
            error={error}
            onChange={withEmptyValue(onChange)}
            onInput={withEmptyValue(onInput)}
            labelAccessibilityVisibility={labelAccessibilityVisibility}
            value={hasEmpty ? toDom(value) : value}
            {...rest}
        >
            {options && options.length > 0 ? (
                (options || []).map((option) =>
                    Array.isArray(option.options) ? (
                        <s-option-group
                            key={option.label}
                            label={option.label}
                            disabled={option.disabled}
                        >
                            {option.options.map((child) => (
                                <s-option
                                    key={child.value}
                                    value={toDom(child.value)}
                                    selected={value === child.value}
                                    disabled={child.disabled}
                                >
                                    {child.label}
                                </s-option>
                            ))}
                        </s-option-group>
                    ) : (
                        <s-option
                            key={option.value}
                            value={toDom(option.value)}
                            selected={value === option.value}
                            disabled={option.disabled}
                        >
                            {option.label}
                        </s-option>
                    )
                )
            ) : (
                children
            )}
        </s-select>
    );
};

Select.propTypes = {
    label: PropTypes.string.isRequired,
    name: PropTypes.string,
    icon: PropTypes.oneOf([
        "", "replace", "search", "split", "link", "edit", "product", "variant", "collection",
        "select", "info", "incomplete", "complete", "color", "money", "adjust", "affiliate",
        "airplane", "alert-bubble", "alert-circle", "alert-diamond", "alert-location",
        "alert-octagon", "alert-octagon-filled", "alert-triangle", "alert-triangle-filled",
        "app-extension", "apps", "archive", "arrow-down", "arrow-down-circle", "arrow-down-right",
        "arrow-left", "arrow-left-circle", "arrow-right", "arrow-right-circle", "arrow-up",
        "arrow-up-circle", "arrow-up-right", "arrows-in-horizontal", "arrows-out-horizontal",
        "asterisk", "attachment", "automation", "backspace", "bag", "bank", "barcode",
        "battery-low", "bill", "blank", "blog", "bolt", "bolt-filled", "book", "book-open",
        "bug", "bullet", "business-entity", "button", "button-press", "calculator", "calendar",
        "calendar-check", "calendar-compare", "calendar-list", "calendar-time", "camera",
        "camera-flip", "caret-down", "caret-left", "caret-right", "caret-up", "cart",
        "cart-abandoned", "cart-discount", "cart-down", "cart-filled", "cart-sale", "cart-send",
        "cart-up", "cash-dollar", "cash-euro", "cash-pound", "cash-rupee", "cash-yen",
        "catalog-product", "categories", "channels", "chart-cohort", "chart-donut",
        "chart-funnel", "chart-histogram-first", "chart-histogram-first-last",
        "chart-histogram-flat", "chart-histogram-full", "chart-histogram-growth",
        "chart-histogram-last", "chart-histogram-second-last", "chart-horizontal", "chart-line",
        "chart-popular", "chart-stacked", "chart-vertical", "chat", "chat-new", "chat-referral",
        "check", "check-circle", "check-circle-filled", "checkbox", "chevron-down",
        "chevron-down-circle", "chevron-left", "chevron-left-circle", "chevron-right",
        "chevron-right-circle", "chevron-up", "chevron-up-circle", "circle", "circle-dashed",
        "clipboard", "clipboard-check", "clipboard-checklist", "clock", "clock-list",
        "clock-revert", "code", "code-add", "collection-featured", "collection-list",
        "collection-reference", "color-none", "compass", "compose", "confetti", "connect",
        "content", "contract", "corner-pill", "corner-round", "corner-square", "credit-card",
        "credit-card-cancel", "credit-card-percent", "credit-card-reader",
        "credit-card-reader-chip", "credit-card-reader-tap", "credit-card-secure",
        "credit-card-tap-chip", "crop", "currency-convert", "cursor", "cursor-banner",
        "cursor-option", "data-presentation", "data-table", "database", "database-add",
        "database-connect", "delete", "delivered", "delivery", "desktop", "disabled",
        "disabled-filled", "discount", "discount-add", "discount-automatic", "discount-code",
        "discount-remove", "dns-settings", "dock-floating", "dock-side", "domain",
        "domain-landing-page", "domain-new", "domain-redirect", "download", "drag-drop",
        "drag-handle", "drawer", "duplicate", "email", "email-follow-up", "email-newsletter",
        "empty", "enabled", "enter", "envelope", "envelope-soft-pack", "eraser", "exchange",
        "exit", "export", "external", "eye-check-mark", "eye-dropper", "eye-dropper-list",
        "eye-first", "eyeglasses", "fav", "favicon", "file", "file-list", "filter",
        "filter-active", "flag", "flip-horizontal", "flip-vertical", "flower", "folder",
        "folder-add", "folder-down", "folder-remove", "folder-up", "food", "foreground",
        "forklift", "forms", "games", "gauge", "geolocation", "gift", "gift-card",
        "git-branch", "git-commit", "git-repository", "globe", "globe-asia", "globe-europe",
        "globe-lines", "globe-list", "graduation-hat", "grid", "hashtag", "hashtag-decimal",
        "hashtag-list", "heart", "hide", "hide-filled", "home", "home-filled", "icons",
        "identity-card", "image", "image-add", "image-alt", "image-explore", "image-magic",
        "image-none", "image-with-text-overlay", "images", "import", "in-progress", "incentive",
        "incoming", "info-filled", "inheritance", "inventory", "inventory-edit", "inventory-list",
        "inventory-transfer", "inventory-updated", "iq", "key", "keyboard", "keyboard-filled",
        "keyboard-hide", "keypad", "label-printer", "language", "language-translate",
        "layout-block", "layout-buy-button", "layout-buy-button-horizontal",
        "layout-buy-button-vertical", "layout-column-1", "layout-columns-2", "layout-columns-3",
        "layout-footer", "layout-header", "layout-logo-block", "layout-popup", "layout-rows-2",
        "layout-section", "layout-sidebar-left", "layout-sidebar-right", "lightbulb",
        "link-list", "list-bulleted", "list-bulleted-filled", "list-numbered", "live",
        "live-critical", "live-none", "location", "location-none", "lock", "map", "markets",
        "markets-euro", "markets-rupee", "markets-yen", "maximize", "measurement-size",
        "measurement-size-list", "measurement-volume", "measurement-volume-list",
        "measurement-weight", "measurement-weight-list", "media-receiver", "megaphone",
        "mention", "menu", "menu-filled", "menu-horizontal", "menu-vertical", "merge",
        "metafields", "metaobject", "metaobject-list", "metaobject-reference", "microphone",
        "microphone-muted", "minimize", "minus", "minus-circle", "mobile", "money-none",
        "money-split", "moon", "nature", "note", "note-add", "notification", "number-one",
        "order", "order-batches", "order-draft", "order-filled", "order-first",
        "order-fulfilled", "order-repeat", "order-unfulfilled", "orders-status", "organization",
        "outdent", "outgoing", "package", "package-cancel", "package-fulfilled",
        "package-on-hold", "package-reassign", "package-returned", "page", "page-add",
        "page-attachment", "page-clock", "page-down", "page-heart", "page-list",
        "page-reference", "page-remove", "page-report", "page-up", "pagination-end",
        "pagination-start", "paint-brush-flat", "paint-brush-round", "paper-check",
        "partially-complete", "passkey", "paste", "pause-circle", "payment", "payment-capture",
        "payout", "payout-dollar", "payout-euro", "payout-pound", "payout-rupee", "payout-yen",
        "person", "person-add", "person-exit", "person-filled", "person-list", "person-lock",
        "person-remove", "person-segment", "personalized-text", "phablet", "phone", "phone-down",
        "phone-down-filled", "phone-in", "phone-out", "pin", "pin-remove", "plan", "play",
        "play-circle", "plus", "plus-circle", "plus-circle-down", "plus-circle-filled",
        "plus-circle-up", "point-of-sale", "point-of-sale-register", "price-list", "print",
        "product-add", "product-cost", "product-filled", "product-list", "product-reference",
        "product-remove", "product-return", "product-unavailable", "profile", "profile-filled",
        "question-circle", "question-circle-filled", "radio-control", "receipt", "receipt-dollar",
        "receipt-euro", "receipt-folded", "receipt-paid", "receipt-pound", "receipt-refund",
        "receipt-rupee", "receipt-yen", "receivables", "redo", "referral-code", "refresh",
        "remove-background", "reorder", "replay", "reset", "return", "reward", "rocket",
        "rotate-left", "rotate-right", "sandbox", "save", "savings", "scan-qr-code",
        "search-add", "search-list", "search-recent", "search-resource", "send", "settings",
        "share", "shield-check-mark", "shield-none", "shield-pending", "shield-person",
        "shipping-label", "shipping-label-cancel", "shopcodes", "slideshow", "smiley-happy",
        "smiley-joy", "smiley-neutral", "smiley-sad", "social-ad", "social-post", "sort",
        "sort-ascending", "sort-descending", "sound", "sports", "star", "star-circle",
        "star-filled", "star-half", "star-list", "status", "status-active", "stop-circle",
        "store", "store-import", "store-managed", "store-online", "sun", "table",
        "table-masonry", "tablet", "target", "tax", "team", "text", "text-align-center",
        "text-align-left", "text-align-right", "text-block", "text-bold", "text-color",
        "text-font", "text-font-list", "text-grammar", "text-in-columns", "text-in-rows",
        "text-indent", "text-indent-remove", "text-italic", "text-quote", "text-title",
        "text-underline", "text-with-image", "theme", "theme-edit", "theme-store",
        "theme-template", "three-d-environment", "thumbs-down", "thumbs-up", "tip-jar",
        "toggle-off", "toggle-on", "transaction", "transaction-fee-add", "transaction-fee-dollar",
        "transaction-fee-euro", "transaction-fee-pound", "transaction-fee-rupee",
        "transaction-fee-yen", "transfer", "transfer-in", "transfer-internal", "transfer-out",
        "truck", "undo", "unknown-device", "unlock", "upload", "variant-list", "video",
        "video-list", "view", "viewport-narrow", "viewport-short", "viewport-tall",
        "viewport-wide", "wallet", "wand", "watch", "wifi", "work", "work-list", "wrench",
        "x", "x-circle", "x-circle-filled"
    ]),
    placeholder: PropTypes.string,
    details: PropTypes.string,
    disabled: PropTypes.bool,
    required: PropTypes.bool,
    error: PropTypes.string,
    value: PropTypes.string,
    labelAccessibilityVisibility: PropTypes.oneOf(["visible", "exclusive"]),
    children: PropTypes.node,
    onChange: PropTypes.func,
    onInput: PropTypes.func,
    options: PropTypes.arrayOf(
        PropTypes.shape({
            // simple option
            value: PropTypes.string,
            label: PropTypes.string.isRequired,
            disabled: PropTypes.bool,
            // or option group
            options: PropTypes.arrayOf(
                PropTypes.shape({
                    value: PropTypes.string.isRequired,
                    label: PropTypes.string.isRequired,
                    disabled: PropTypes.bool,
                })
            ),
        })
    ),
};

/* ================================
    OPTION
================================ */
const Option = ({
    value,
    selected,
    defaultSelected,
    disabled,
    children,
    ...rest
}) => {
    return (
        <s-option
            value={value}
            selected={selected}
            defaultSelected={defaultSelected}
            disabled={disabled}
            {...rest}
        >
            {children}
        </s-option>
    );
};

Option.propTypes = {
    value: PropTypes.string.isRequired,
    selected: PropTypes.bool,
    defaultSelected: PropTypes.bool,
    disabled: PropTypes.bool,
    children: PropTypes.node,
};

/* ================================
    OPTION GROUP
================================ */
const OptionGroup = ({
    label,
    disabled,
    children,
    ...rest
}) => {
    return (
        <s-option-group label={label} disabled={disabled} {...rest}>
            {children}
        </s-option-group>
    );
};

OptionGroup.propTypes = {
    label: PropTypes.string.isRequired,
    disabled: PropTypes.bool,
    children: PropTypes.node,
};

// Export all components
export { Select, Option, OptionGroup };
export default Select;

// <Select label="Customer group" name="group">
//     <Option value="retail">Retail</Option>
//     <Option value="wholesale" selected>Wholesale</Option>
//     <Option value="vip">VIP</Option>
// </Select>
//
// // With option groups
// <Select label="Product category" name="category">
//     <OptionGroup label="Clothing">
//         <Option value="shirts">Shirts</Option>
//         <Option value="pants">Pants</Option>
//     </OptionGroup>
//     <OptionGroup label="Accessories">
//         <Option value="hats">Hats</Option>
//         <Option value="bags">Bags</Option>
//     </OptionGroup>
// </Select>

