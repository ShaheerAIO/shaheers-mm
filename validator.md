# Menu Data Validator: error rules

Source: `Menu_Data_Validator.html`, validator block (lines 180 to 1593). Rule IDs are added here so rules can be referenced. Messages are quoted from the code where they matter.

## 0. How errors are produced

- The file is read as a workbook. Each sheet is a header row plus data rows. Fully blank rows are skipped.
- Row numbers in errors are Excel row numbers (data row 1 is row 2). Row 0 means a sheet or column problem.
- Every error is sorted into one of nine types for the filter: Structure, Required & options, Duplicates, Links & references, Format & type, Selection limits, Conflicting settings, Visibility, Pricing.
- Columns not listed in the schema are ignored, with one exception (third-party price columns, rule S3).
- **One blank required cell hides the rest of that row.** If rule B1 fires for a row, none of the format rules (section 3) or the Item and 3PO row rules run on that row. Image and color checks still run first. Modifier rules (section 9) run regardless.
- Errors on `Item.stationIds` are dropped before display (see section 10).

## 1. Structure

| ID | Sheet | Error fires when | Message |
| --- | --- | --- | --- |
| S1 | Any required sheet | The sheet is missing. Required: Menu, Category, Category ModifierGroups, Category Modifiers, Category Items, Item, Item Modifiers, Item Modifier Group, Modifier Group, Modifier, Modifier Option, Modifier ModifierOptions, Allergen, Tag, Item 3PO, Modifier Option 3PO. Sales Category is optional. | Sheet missing |
| S2 | Any sheet in the schema | A column listed in the schema for that sheet is not in the header row. | Column missing |
| S3 | Item, Modifier Option | A column named doordashPrice, grubhubPrice or ubereatsPrice exists (spaces, dashes, underscores and case ignored). These belong on the 3PO sheets. | Unexpected column |

Expected columns per sheet (a column marked * may be blank):

- **Menu:** id, menuName, posDisplayName, posButtonColor, picture*, sortOrder, settingId*, visibility*
- **Category:** id, categoryName, posDisplayName, kdsDisplayName, color, image*, kioskImage*, parentCategoryId*, tagIds*, menuIds*, sortOrder*, settingId*, visibility*
- **Category ModifierGroups:** categoryId, modifierGroupId, sortOrder
- **Category Modifiers:** categoryId, modifierId, sortOrder
- **Category Items:** id, categoryId, itemId, sortOrder
- **Item:** id, itemName, posDisplayName, kdsName, itemDescription*, itemPicture*, onlineImage*, landscapeImage*, thirdPartyImage*, kioskItemImage*, itemPrice, taxLinkedWithParentSetting, calculatePricesWithTaxIncluded, takeoutException, stockStatus, stockValue*, orderQuantityLimit, minLimit*, maxLimit*, noMaxLimit*, stationIds, directToKdx, preparationTime*, calories*, tagIds*, inheritTagsFromCategory, saleCategory, saleCategoryId*, allergenIds*, inheritModifiersFromCategory, addonIds*, isSpecialRequest, settingId*, isServeColdExempted, visibility*
- **Sales Category (optional sheet):** id, name, isDefault
- **Item Modifiers:** itemId, modifierId, sortOrder
- **Item Modifier Group:** itemId, modifierGroupId, sortOrder
- **Modifier Group:** id, groupName, posDisplayName, visibility*, modifierIds
- **Modifier:** id, modifierName, posDisplayName, isNested, addNested, modifierOptionPriceType, isOptional, canGuestSelectMoreModifiers, multiSelect, limitIndividualModifierSelection, minSelector, maxSelector, noMaxSelection, prefix*, pizzaSelection, stockStatus, price*, visibility*, parentModifierId*, isSizeModifier, modType, isWholeDynamicPricingEnabled, sortOrder*
- **Modifier Option:** id, optionName, posDisplayName, price, isStockAvailable, isSizeModifier
- **Modifier ModifierOptions:** modifierId, modifierOptionId, isDefaultSelected, sortOrder (plus maxLimit, which is read but not in the schema)
- **Allergen:** id, allergenName, iconId, isDefault
- **Tag:** id, tagName, iconId, isDefault
- **Item 3PO:** id, tpoType, deliveryPrice*, pickupPrice*, inheritGeneralSettings, itemId
- **Modifier Option 3PO:** id, tpoType, deliveryPrice*, pickupPrice*, inheritGeneralSettings, modifierOptionId

## 2. Required cells

| ID | Sheet | Error fires when | Message |
| --- | --- | --- | --- |
| B1 | All | A required column is blank. Required means every column in the schema except the blank-allowed ones: rules starting `choice` or `optional`, `nonNegativeChoiceNumber`, image URLs, parent IDs, multi-ID lists (except `modifierIds`), visibility on Menu, Category, Item, Modifier and Modifier Group, third-party price columns on Item and Modifier Option, and `maxLimit` on Modifier ModifierOptions. | Non-empty text / Empty cell |
| B2 | Item 3PO | `inheritGeneralSettings` is TRUE and any other required column (id, tpoType, itemId) is blank. Pickup and delivery price are exempt here. | Non-empty text / Empty cell |
| B3 | Modifier Group | `modifierIds` is blank or has no IDs. | Modifier Group must have at least one modifier |
| B4 | Modifier ModifierOptions | `maxLimit` is blank but the modifier has `limitIndividualModifierSelection` TRUE. | maxLimit is blank, but limitIndividualModifierSelection is TRUE for this modifier. Enter a positive whole number in maxLimit |
| B5 | Sales Category | `name` is blank. | Sales category name is required |

## 3. Format and type (one value at a time)

| ID | Rule name | Error fires when |
| --- | --- | --- |
| F1 | string | Value is not text or is blank. A name typed as a pure number is read as a number by Excel and fails. |
| F2 | 30Characters | Trimmed length is not 1 to 30. |
| F3 | 40Characters | Trimmed length is not 2 to 40. |
| F4 | 60Characters | Trimmed length is not 2 to 60. |
| F5 | 72Characters | Trimmed length is not 2 to 72. |
| F6 | multiName | Blank, longer than 40, or shorter than 2 unless it is all digits. Message: "2 - 40 characters". |
| F7 | imageUrl | Blank is fine. Otherwise errors if the URL: matches a SQL injection pattern; contains script or HTML code; uses `javascript:`, `data:`, `vbscript:` or `file:`; or is not a web address (must start with http:// or https:// and a host containing a dot). |
| F8 | id | Value is not digits only. |
| F9 | choiceNumber | Value is present and not a number (integer or decimal, negatives allowed). |
| F10 | number | Blank or not a number (negatives allowed). |
| F11 | nonNegativeNumber | Blank or not a number; or below 0 ("Negative number is not allowed."). |
| F12 | nonNegativeChoiceNumber | Present and not a number; or below 0 ("Negative pricing is not allowed."). |
| F13 | boolean | Anything other than TRUE or FALSE (any case). Blank is caught by B1. |
| F14 | choiceBoolean | Present and not TRUE or FALSE. |
| F15 | choiceString | Present and not text (a number fails). |
| F16 | optionalInteger | Present and not a whole number of 0 or more. Message: "positive integer". |
| F17 | multipleIds | Present and any comma-separated part is not a whole number of 1 or more ("multiple positive integers"). |
| F18 | colorCode | Not `#RRGGBB`; or valid hex that is not in the allowed palette. Menu sheet uses the 10 menu colors, every other sheet the 30 category colors. |
| F19 | stockStatus (Item) | Value is not one of inStock, outStock, limitStock. Case-sensitive. |
| F20 | Modifier.modifierOptionPriceType | Not one of Individual, Group, NoCharge. |
| F21 | Modifier.modType | Not one of Required, Optional, Push Optional. |
| F22 | tpoType (Item 3PO, Modifier Option 3PO) | Not one of grubhub, doordash, uber_eats. |
| F23 | Modifier ModifierOptions.maxLimit | Present but not a whole number of 1 or more. Message: "maxLimit X is not valid. Enter a positive whole number in maxLimit". |

Which rule each column uses:

- **Menu:** id number; menuName 30Characters; posDisplayName 60Characters; posButtonColor colorCode; picture imageUrl; sortOrder nonNegativeNumber; settingId multipleIds; visibility visibility.
- **Category:** id number; categoryName multiName; posDisplayName 60Characters; kdsDisplayName 40Characters; color colorCode; image and kioskImage imageUrl; parentCategoryId id; tagIds, menuIds, settingId multipleIds; sortOrder choiceNumber (see C6, C7); visibility visibility.
- **Category ModifierGroups, Category Modifiers, Item Modifiers, Item Modifier Group:** both IDs number; sortOrder nonNegativeNumber.
- **Category Items:** id, categoryId, itemId number; sortOrder nonNegativeNumber.
- **Item:** id number; itemName and posDisplayName 60Characters; kdsName 40Characters; itemDescription choiceString; the five image columns imageUrl; itemPrice nonNegativeNumber; taxLinkedWithParentSetting, calculatePricesWithTaxIncluded, takeoutException, orderQuantityLimit, directToKdx, inheritTagsFromCategory, inheritModifiersFromCategory, isSpecialRequest, isServeColdExempted boolean; stockStatus stockStatus; stockValue, calories, saleCategoryId optionalInteger; minLimit, maxLimit, preparationTime choiceNumber; noMaxLimit choiceBoolean; stationIds (ignored, section 10); tagIds, allergenIds, addonIds, settingId multipleIds; saleCategory string; visibility visibility.
- **Sales Category:** id number; name string; isDefault boolean.
- **Modifier Group:** id number; groupName string; posDisplayName 60Characters; visibility visibility; modifierIds multipleIds.
- **Modifier:** id number; modifierName multiName; posDisplayName 60Characters; isNested, addNested, isOptional, canGuestSelectMoreModifiers, multiSelect, limitIndividualModifierSelection, noMaxSelection, pizzaSelection, stockStatus, isSizeModifier, isWholeDynamicPricingEnabled boolean; minSelector, maxSelector number; prefix choiceString; price nonNegativeChoiceNumber; parentModifierId id; sortOrder choiceNumber (checked only on nested modifiers); visibility visibility.
- **Modifier Option:** id number; optionName 72Characters; posDisplayName 60Characters; price nonNegativeNumber; isStockAvailable, isSizeModifier boolean.
- **Modifier ModifierOptions:** modifierId, modifierOptionId number; isDefaultSelected boolean; sortOrder nonNegativeNumber; maxLimit see B4 and F23.
- **Allergen:** id, iconId number; allergenName string; isDefault boolean.
- **Tag:** id, iconId number; tagName string; isDefault boolean.
- **Item 3PO / Modifier Option 3PO:** id, itemId or modifierOptionId number; tpoType enum; deliveryPrice, pickupPrice choiceNumber; inheritGeneralSettings boolean.

## 4. Duplicates

| ID | Sheet | Error fires when | Message |
| --- | --- | --- | --- |
| D1 | Every sheet with an `id` column | The same ID appears twice. | Unique id |
| D2 | Category Items, Item Modifiers, Category Modifiers, Category ModifierGroups, Item Modifier Group, Modifier ModifierOptions | The same pair of IDs appears twice (Category + Item, Item + Modifier, Category + Modifier, Category + ModifierGroup, Item + ModifierGroup, Modifier + ModifierOption). | Duplicate X combination not allowed |
| D3 | Sales Category | Two names match after trimming, collapsing spaces and ignoring case. | Unique sales category name |
| D4 | Menu, Category, Item | A `settingId` value is used by more than one row in the same sheet. | settingId "N" is duplicated within "Sheet" sheet |
| D5 | Menu, Category, Item | The same `settingId` is used in more than one of those sheets. | settingId "N" is used across multiple sheets (...) |

## 5. Links and references

| ID | Sheet and column | Error fires when |
| --- | --- | --- |
| L1 | Category.menuIds | An ID is not in the Menu sheet. |
| L2 | Category.tagIds, Item.tagIds | An ID is not in the Tag sheet. |
| L3 | Item.allergenIds | An ID is not in the Allergen sheet. |
| L4 | Item.addonIds | An ID is not in the Item sheet. |
| L5 | Modifier Group.modifierIds | An ID is not in the Modifier sheet. |
| L6 | Menu, Category, Item .settingId | An ID is not in the Setting sheet. If there is no Setting sheet, every settingId fails. |
| L7 | Category.parentCategoryId | Value (when not blank or the text "null") is not a Category ID. Message: "Invalid parent ID. Check against the 'category' ID column." |
| L8 | Modifier.parentModifierId | Value is not a Modifier ID. Message: "Invalid parent ID ...". Also see M15. |
| L9 | The six relation sheets | A column value is not an ID in the referenced sheet. Category Items: Category and Item. Item Modifiers: Item and Modifier. Category Modifiers: Category and Modifier. Category ModifierGroups: Category and Modifier Group. Item Modifier Group: Item and Modifier Group. Modifier ModifierOptions: Modifier and Modifier Option. Message: "X contain invalid value: Expected reference to a valid ID from the 'Y' sheet." |
| L10 | Item.saleCategoryId | The Sales Category sheet has IDs and the value is not one of them. Skipped when the sheet is missing or empty. |
| L11 | Category Modifiers, Item Modifiers | The linked modifier is a nested child (`isNested` TRUE). Message: "Nested modifier should not be directly linked to Category/Item". |
| L12 | Menu, Category, Item .settingId | The cell contains a comma. A settingId must be a single ID. |
| L13 | Menu, Category, Item .settingId | The ID exists in the Setting sheet but its `type` is a different entity (for example a Category setting used on an Item). |

## 6. Visibility

Allowed values: groups OnPrem, OffPrem, Catering; devices pos, mpos, kiosk, nugget, Qr (OnPrem), uberEats, grubhub, doordash, online, Website (OffPrem), inQuiry, EasyCatering (Catering). Per the dev's rules guide, Website belongs to the OffPrem group. The validator code also accepts it as a standalone value, so Website alone is valid too. Case and spaces are ignored. A cell can be a comma list or a JSON array. Blank is allowed.

| ID | Error fires when |
| --- | --- |
| V1 | Any entry is not an allowed group or device. |
| V2 | The same group or device is listed twice (only checked if V1 passes). |
| V3 | A nested child modifier has any visibility value (rule M1). |

## 7. Pricing

| ID | Sheet | Error fires when |
| --- | --- | --- |
| P1 | Item | `itemPrice` is above 9999. Message: "Item price must not exceed 9999". |
| P2 | Item, Modifier Option | `itemPrice`, `price` blank, not numeric, or negative (F11). |
| P3 | Modifier | `price` present and negative (F12). |
| P4 | Item 3PO, Modifier Option 3PO | `inheritGeneralSettings` is TRUE and `pickupPrice` or `deliveryPrice` has a value. "must be empty when inheritGeneralSettings is TRUE". |
| P5 | Item 3PO, Modifier Option 3PO | `inheritGeneralSettings` is FALSE and `pickupPrice` or `deliveryPrice` is blank. "cannot be empty when inheritGeneralSettings is FALSE". |
| P6 | Modifier (parent) | Parent `price` is not 0 (M13). |
| P7 | Modifier (parent) | Parent `modifierOptionPriceType` is not NoCharge (M14). |
| P8 | Item, Modifier Option | A third-party price column exists (S3). |

## 8. Conflicting settings outside the Modifier sheet

| ID | Sheet | Error fires when | Message |
| --- | --- | --- | --- |
| C1 | Item | `minLimit` and `maxLimit` are both numbers and `maxLimit` is less than `minLimit`. Equal values pass. | Max Limit must be greater than Min Limit |
| C2 | Item | `directToKdx` is TRUE and `stationIds` has a value. | Station IDs must be empty when direct to KDX is enabled. |
| C3 | Item | `takeoutException` is FALSE and `isServeColdExempted` is TRUE. | Served-cold exemption can only be enabled when takeout exemption is enabled. |
| C4 | Sales Category | `isDefault` is TRUE but the name is not a system sales category. | System sales category name |
| C5 | Sales Category | `isDefault` is not TRUE but the name is a system sales category. System list: Food Sales, Beer Sales, Wine Sales, Liquor Sales, Non-Alcoholic Beverages Sales, Non-Food Items, Cocktails, Mocktails, Catering Sales. | System sales category cannot be imported as custom |
| C6 | Category | A category without `parentCategoryId` (blank or "null") has a `sortOrder`. | sortOrder must be empty for a category with no parentCategoryId |
| C7 | Category | A subcategory (has `parentCategoryId`) has a blank or non-numeric or negative `sortOrder`. | number (sortOrder is required for a category with a parentCategoryId) |
| C8 | Sales Category | `name` is longer than 255 characters. | Sales category name cannot exceed 255 characters |

## 9. Modifier sheet rules

A row is checked when its `id` is not blank. Type is read from two flags:

- Parent: `isNested` FALSE and `addNested` TRUE.
- Nested child: `isNested` TRUE and `addNested` FALSE.
- Standard: both FALSE.
- Invalid: both TRUE.

"Standard or nested child" below means every row that is not a parent. Messages are prefixed with the row label, for example `Parent modifier "Fries" (ID 12): ...`.

### Structure and links

| ID | Applies to | Error fires when |
| --- | --- | --- |
| M1 | Nested child | `visibility` has a value. |
| M2 | Nested child | `pizzaSelection` is TRUE. |
| M3 | Nested child | `isWholeDynamicPricingEnabled` is TRUE. |
| M4 | Nested child | `sortOrder` is blank. |
| M5 | Not nested | `pizzaSelection` is FALSE and `isWholeDynamicPricingEnabled` is TRUE. |
| M6 | Standard | `parentModifierId` has a value. |
| M7 | Any | `isNested` and `addNested` are both TRUE. |
| M8 | Parent | `parentModifierId` has a value. Only one level of nesting is allowed. |
| M9 | Any with modType | `isOptional` is TRUE but `modType` is not Optional or Push Optional; or `isOptional` is FALSE but `modType` is not Required. |
| M10 | Parent | The parent has rows in Modifier ModifierOptions. Options belong under nested children. |
| M15 | Any with parentModifierId | The ID is not in the Modifier sheet; or the referenced modifier is not a parent (it must have `isNested` FALSE and `addNested` TRUE). |
| M16 | Standard or nested child, required | No options are linked in Modifier ModifierOptions. |
| M25 | Parent, required | No nested child points to it through `parentModifierId`. |

### Parent selection rules

| ID | Error fires when |
| --- | --- |
| M13 | `price` is not 0. |
| M14 | `modifierOptionPriceType` is not NoCharge. |
| M18 | `canGuestSelectMoreModifiers` is TRUE. |
| M19 | `multiSelect` is TRUE. |
| M20 | `limitIndividualModifierSelection` is TRUE. |
| M21 | Optional parent and `minSelector` is not 0. |
| M22 | Required parent and `minSelector` is not a whole number, is below 1, or is above `maxSelector`. |
| M23 | `maxSelector` is not a whole number or is below the minimum (and below 1). |
| M24 | `maxSelector` is higher than the number of nested children the parent has. |

### Standard and nested child selection rules

`limitsEnabled` means `canGuestSelectMoreModifiers` TRUE or `multiSelect` TRUE.

| ID | Error fires when |
| --- | --- |
| M11 | `limitIndividualModifierSelection` is TRUE and `multiSelect` is FALSE (applies to every non-parent). |
| M12 | Optional and `minSelector` is not 0; or required and `minSelector` is below 1 or not a number. |
| M17 | `minSelector` is above 0, multiple options allowed, quantities off, and the minimum is higher than the number of linked options. |
| M26 | `minSelector` is not a whole number. |
| M27 | `limitsEnabled` is FALSE and `minSelector` is not 0 (optional) or 1 (required). |
| M28 | `noMaxSelection` is FALSE and `maxSelector` is not a whole number, or is below the larger of the minimum and 1. |
| M29 | `limitsEnabled` is FALSE and `maxSelector` is not 1. |
| M30 | `limitsEnabled` is FALSE and `noMaxSelection` is TRUE. |
| M31 | Multiple options allowed, quantities off, No max off, and `maxSelector` is higher than the number of linked options. |
| M32 | The number of options with `isDefaultSelected` TRUE is above the allowed count. Allowed count is 1 if multiple options are off, unlimited if No max is on, otherwise `maxSelector`. Quantities are not counted. |

### Per-option quantity limits (quantities on and individual limits on)

| ID | Error fires when |
| --- | --- |
| M33a | The number of `maxLimit` records does not match the number of linked options, or the option IDs do not line up. "each linked option needs a maximum quantity limit". |
| M33b | `minSelector` is above the capacity. Capacity is the sum of the option limits when multiple options are allowed, otherwise the highest single limit. |
| M33c | No max is off and `maxSelector` is below the highest option limit. |
| M33d | No max is off and `maxSelector` is above the capacity. |
| M33e | A single option's `maxLimit` is blank or not a whole number of 1 or more (B4, F23). |

## 10. Things that look like rules but do not raise errors

- **Item.stationIds:** the column is on the ignore list, so every error on it is removed. The valid station list in the config is empty, a placeholder to be filled in.
- **System sales categories:** the nine names above are taken from the sample file and may not be the full list.
- **Unknown columns and sheets:** a sheet or column that is not in the schema is not reported (except S3). The Setting sheet is read for cross-checks (L6, L12, L13) but is not itself validated.
- **Visibility default:** a missing visibility column is added with `["OnPrem","OffPrem"]` when the fix is applied.
- **Image file type:** extensions are never checked, only safety and that it looks like a web address.
- **Category name uniqueness, item name uniqueness, Item.saleCategory text against Sales Category names:** not checked.
- **Nested depth:** the validator allows exactly one level of nesting (parent, then nested child). It rejects a parent that has a parent (M8) and a child pointing at anything that is not a parent (M15). A tree like Combo Sides, Fries, Build Your Fries, Style cannot be imported in this format today.