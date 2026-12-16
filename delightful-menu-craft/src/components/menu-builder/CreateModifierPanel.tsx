import { useState, useMemo, useEffect, useRef } from 'react';
import { useMenuStore } from '@/store/menuStore';
import { X, Plus, Trash2, Save, Check, GitBranch, List, Search, ChevronDown, GripVertical, ArrowUpDown, Sparkles } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type { Modifier, ModifierOption } from '@/types/menu';
import { formatModifierForSelect, formatModifierOptionForSelect } from '@/lib/modifierLabels';
import { resolveOptionPrice } from '@/lib/optionPriceScope';
import { parseBulkOptionNames } from '@/lib/bulkOptionNames';
import { modifierSelectionCeiling } from '@/lib/posPricing';
import { describeMaxRange, getSelectionBounds, isValidIndividualLimit, resolveMax, resolveMin } from '@/lib/modifierSelectionRules';
import { useClearableIntInput } from '@/hooks/useClearableIntInput';
import { NumberStepperInput } from '@/components/ui/number-stepper-input';
import { PriceStepperInput } from '@/components/ui/price-stepper-input';
import { OptionThreePoPricingDialog } from '@/components/modifier-library/OptionThreePoPricingDialog';
import { hasThreePoOverride } from '@/lib/threePoPricing';
import {
  VISIBILITY_CHANNELS,
  defaultVisibility,
  getChannelsByGroup,
  toggleVisibilityChannel,
  type VisibilityChannelKey,
} from '@/lib/visibility';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

interface CreateModifierPanelProps {
  itemId: number;
}

type OptionDraft = {
  id: string; // temporary ID for React key
  type: 'existing' | 'new';
  optionName: string;
  posDisplayName: string;
  price: number;
  isDefaultSelected: boolean;
  maxQtyPerOption: number; // per-option limit, used while Individual is on
  /** Serialized ThreePoPricing; undefined = every platform inherits the price. */
  threePoPricing?: string;
} & (
  | { type: 'existing'; existingOptionId: number }
  | { type: 'new'; isStockAvailable: boolean; isSizeModifier: boolean }
);

function getModifierNameError(value: string): string | null {
  const trimmed = value.trim();
  if (value.length > 0 && trimmed.length === 0) return 'Modifier name cannot contain spaces only';
  if (trimmed.length === 0) return 'Modifier name required';
  if (/^\d$/.test(trimmed)) return null;
  if (trimmed.length < 1 || trimmed.length > 40) return 'Modifier name must be between 1-40 characters';
  return null;
}

function getModifierPosNameError(value: string): string | null {
  const trimmed = value.trim();
  if (value.length > 0 && trimmed.length === 0) return 'POS name cannot contain spaces only';
  if (trimmed.length === 0) return 'POS name required';
  if (trimmed.length < 1 || trimmed.length > 60) return 'POS name must be between 1-60 characters';
  return null;
}

export function CreateModifierPanel({ itemId }: CreateModifierPanelProps) {
  const {
    setIsCreatingModifier,
    setIsCreatingOption,
    pendingOption,
    setPendingOption,
    modifiers,
    modifierOptions,
    modifierModifierOptions,
    itemModifiers,
    items,
    addModifier,
    updateModifier,
    addModifierOption,
    updateModifierOption,
    addModifierModifierOption,
    addItemModifier,
    getNextId,
  } = useMenuStore();

  // Modifier fields
  const [modifierName, setModifierName] = useState('');
  const [posDisplayName, setPosDisplayName] = useState('');
  /** Match modifier name vs separate POS label */
  const [posDisplayMode, setPosDisplayMode] = useState<'match_modifier' | 'custom_pos'>('match_modifier');
  const [prefix, setPrefix] = useState('');
  const [minSelector, setMinSelector] = useState(0);
  const [maxSelector, setMaxSelector] = useState(1);
  const [noMaxSelection, setNoMaxSelection] = useState(false);
  const [isOptional, setIsOptional] = useState('Select any');
  const [onPrem, setOnPrem] = useState(true);
  const [offPrem, setOffPrem] = useState(true);
  const [channelVisibility, setChannelVisibility] = useState<Record<VisibilityChannelKey, boolean>>(defaultVisibility());
  const [openChannelGroup, setOpenChannelGroup] = useState<string | null>(null);
  const [pizzaSelection, setPizzaSelection] = useState(false);
  const [isSizeModifier, setIsSizeModifier] = useState(false);
  const [modifierOptionPriceType, setModifierOptionPriceType] = useState('Individual');
  const [multiSelect, setMultiSelect] = useState(false);
  const [canGuestSelectMoreModifiers, setCanGuestSelectMoreModifiers] = useState(false);
  const [limitIndividual, setLimitIndividual] = useState(false);

  // Modifier type mode — mutually exclusive
  type ModifierMode = 'flat' | 'nested';
  const [modifierMode, setModifierMode] = useState<ModifierMode>('flat');

  // Options being added to this modifier
  const [options, setOptions] = useState<OptionDraft[]>([]);
  const [optionSortMenuOpen, setOptionSortMenuOpen] = useState(false);
  const optionSortMenuRef = useRef<HTMLDivElement>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  // Draft id of the option whose third-party pricing dialog is open (null = closed).
  const [threePoOptionDraftId, setThreePoOptionDraftId] = useState<string | null>(null);
  const [bulkCreateText, setBulkCreateText] = useState('');
  const [bulkFromLibraryOpen, setBulkFromLibraryOpen] = useState(false);
  const [bulkLibrarySearch, setBulkLibrarySearch] = useState('');
  const [bulkLibrarySelection, setBulkLibrarySelection] = useState<number[]>([]);
  const [showSaveNotification, setShowSaveNotification] = useState(false);

  const [touched, setTouched] = useState({ modifierName: false, posDisplayName: false });

  // Nested modifier IDs selected during creation
  const [nestedModifierIds, setNestedModifierIds] = useState<number[]>([]);

  // Inline child modifier creation form (nested mode only)
  type ChildOptionRow = { id: string; name: string; price: number };
  const [isCreatingChild, setIsCreatingChild] = useState(false);
  const [childName, setChildName] = useState('');
  const [childOptions, setChildOptions] = useState<ChildOptionRow[]>([
    { id: `co-${Date.now()}`, name: '', price: 0 },
  ]);

  // Modifiers available to nest: not already parented elsewhere, and not
  // themselves a parent of nested modifiers — nesting is one level only.
  const availableNestedModifiers = useMemo(() => {
    return modifiers.filter(m =>
      !nestedModifierIds.includes(m.id) &&
      (m.parentModifierId === 0) &&
      !m.addNested
    );
  }, [modifiers, nestedModifierIds]);

  const nestedModifiersList = useMemo(() => {
    return nestedModifierIds
      .map(id => modifiers.find(m => m.id === id))
      .filter((m): m is Modifier => m !== undefined);
  }, [nestedModifierIds, modifiers]);

  useEffect(() => {
    if (bulkFromLibraryOpen) {
      setBulkLibrarySelection([]);
      setBulkLibrarySearch('');
    }
  }, [bulkFromLibraryOpen]);

  // Sync minSelector with selection type for nested containers: Required/Select
  // one force a minimum of 1; every other type resets to 0. Flat modifiers get
  // this from the selection-bounds effect further down.
  useEffect(() => {
    if (modifierMode !== 'nested') return;
    if (isOptional === 'Required' || isOptional === 'Select one') {
      if (minSelector === 0) setMinSelector(1);
    } else if (minSelector !== 0) {
      setMinSelector(0);
    }
  }, [isOptional, modifierMode]);

  useEffect(() => {
    if (posDisplayMode === 'match_modifier') {
      setPosDisplayName(modifierName);
    }
  }, [modifierName, posDisplayMode]);

  // No-charge modifiers can't carry per-option prices — zero any that were
  // entered before switching pricing type.
  const isNoCharge = modifierOptionPriceType === 'NoCharge';
  useEffect(() => {
    if (!isNoCharge) return;
    setOptions((opts) => (opts.some((o) => o.price !== 0) ? opts.map((o) => ({ ...o, price: 0 })) : opts));
  }, [isNoCharge]);

  // Group pricing: every option shares one surcharge. Keep them equal — on
  // switching to Group, and whenever an option is added/removed — so the single
  // shared field stays authoritative. Uses options[0]'s price as the shared value.
  const isGroup = modifierOptionPriceType === 'Group';
  const groupPrice = options[0]?.price ?? 0;
  useEffect(() => {
    if (!isGroup) return;
    setOptions((opts) => {
      if (opts.length === 0) return opts;
      const shared = opts[0].price;
      return opts.some((o) => o.price !== shared) ? opts.map((o) => ({ ...o, price: shared })) : opts;
    });
  }, [isGroup, options.length]);
  const setGroupPrice = (v: number) =>
    setOptions((opts) => opts.map((o) => ({ ...o, price: v })));

  useEffect(() => {
    if (!optionSortMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (optionSortMenuRef.current && !optionSortMenuRef.current.contains(e.target as Node)) {
        setOptionSortMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [optionSortMenuOpen]);

  // Watch for pending option from CreateOptionPanel
  useEffect(() => {
    if (pendingOption) {
      const option: OptionDraft = {
        id: `new-${Date.now()}`,
        type: 'new',
        optionName: pendingOption.optionName,
        posDisplayName: pendingOption.posDisplayName,
        price: 0,
        isDefaultSelected: false,
        maxQtyPerOption: 1,
        isStockAvailable: pendingOption.isStockAvailable,
        isSizeModifier: pendingOption.isSizeModifier,
      };

      setOptions(prev => [...prev, option]);
      setPendingOption(null); // Clear the pending option
    }
  }, [pendingOption, setPendingOption]);

  // Get available options (not yet added to this modifier)
  const availableOptions = useMemo(() => {
    const addedOptionIds = options
      .filter(opt => opt.type === 'existing')
      .map(opt => (opt as Extract<OptionDraft, { type: 'existing' }>).existingOptionId);

    return modifierOptions.filter(o => !addedOptionIds.includes(o.id));
  }, [modifierOptions, options]);

  const libraryDialogFilteredOptions = useMemo(() => {
    const q = bulkLibrarySearch.trim().toLowerCase();
    if (!q) return availableOptions;
    return availableOptions.filter((o) => {
      const name = o.optionName.toLowerCase();
      const pos = (o.posDisplayName ?? '').toLowerCase();
      const label = formatModifierOptionForSelect(o).toLowerCase();
      return name.includes(q) || pos.includes(q) || label.includes(q);
    });
  }, [availableOptions, bulkLibrarySearch]);

  // Get existing item modifiers count for sort order
  const itemModifiersCount = useMemo(() => {
    return itemModifiers.filter(im => im.itemId === itemId).length;
  }, [itemModifiers, itemId]);

  const handleBulkAddExistingFromLibrary = () => {
    if (bulkLibrarySelection.length === 0) return;
    const existingIds = new Set(
      options.filter((o) => o.type === 'existing').map((o) => o.existingOptionId),
    );
    const newDrafts: OptionDraft[] = [];
    for (const id of bulkLibrarySelection) {
      if (existingIds.has(id)) continue;
      const option = modifierOptions.find((o) => o.id === id);
      if (!option) continue;
      existingIds.add(id);
      newDrafts.push({
        id: `existing-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        type: 'existing',
        existingOptionId: id,
        optionName: option.optionName,
        posDisplayName: option.posDisplayName,
        price: resolveOptionPrice(option, modifierModifierOptions),
        isDefaultSelected: false,
        maxQtyPerOption: 1,
        threePoPricing: option.threePoPricing,
      });
    }
    if (newDrafts.length > 0) setOptions((prev) => [...prev, ...newDrafts]);
    setBulkLibrarySelection([]);
    setBulkFromLibraryOpen(false);
  };

  const handleBulkCreateFromLines = () => {
    const parsed = parseBulkOptionNames(bulkCreateText);
    if (parsed.length === 0) return;
    // POS importer requires option names ≥ 2 chars — skip any that are too short.
    const names = parsed.filter((n) => n.trim().length >= 2);
    const skipped = parsed.length - names.length;
    if (skipped > 0) {
      toast.warning(`Skipped ${skipped} option name${skipped > 1 ? 's' : ''} shorter than 2 characters.`);
    }
    if (names.length === 0) return;
    const newDrafts: OptionDraft[] = names.map((name, i) => ({
      id: `new-bulk-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 9)}`,
      type: 'new' as const,
      optionName: name,
      posDisplayName: name,
      price: 0,
      isDefaultSelected: false,
      maxQtyPerOption: 1,
      isStockAvailable: true,
      isSizeModifier: false,
    }));
    setOptions((prev) => [...prev, ...newDrafts]);
    setBulkCreateText('');
  };

  const handleCreateNewOption = () => {
    setIsCreatingOption(true);
  };

  const handleOptionCreated = (newOption: {
    optionName: string;
    posDisplayName: string;
    isStockAvailable: boolean;
    isSizeModifier: boolean;
  }) => {
    const option: OptionDraft = {
      id: `new-${Date.now()}`,
      type: 'new',
      optionName: newOption.optionName,
      posDisplayName: newOption.posDisplayName,
      price: 0,
      isDefaultSelected: false,
      maxQtyPerOption: 1,
      isStockAvailable: newOption.isStockAvailable,
      isSizeModifier: newOption.isSizeModifier,
    };

    setOptions([...options, option]);
    setIsCreatingOption(false);
  };

  const handleRemoveOption = (optionId: string) => {
    setOptions(options.filter(opt => opt.id !== optionId));
  };

  const handleOptionDragStart = (e: React.DragEvent<HTMLDivElement>, index: number) => {
    setDragIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleOptionDragOver = (e: React.DragEvent<HTMLDivElement>, index: number) => {
    if (dragIndex === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (index !== dragOverIndex) setDragOverIndex(index);
  };

  const handleOptionDrop = (e: React.DragEvent<HTMLDivElement>, index: number) => {
    e.preventDefault();
    if (dragIndex === null) return;
    const from = dragIndex;
    const to = index;
    setDragIndex(null);
    setDragOverIndex(null);
    if (from === to) return;
    setOptions(prev => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  const handleOptionDragEnd = () => {
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const handleOptionPriceChange = (optionId: string, price: number) => {
    setOptions(
      options.map(opt =>
        opt.id === optionId ? { ...opt, price } : opt
      )
    );
  };

  /** Sort the draft options by name or price. */
  const handleSortOptions = (key: 'name-asc' | 'name-desc' | 'price-asc' | 'price-desc') => {
    setOptions((opts) => {
      const sorted = [...opts].sort((a, b) => {
        if (key === 'price-asc' || key === 'price-desc') return a.price - b.price;
        return a.optionName.localeCompare(b.optionName, undefined, { sensitivity: 'base' });
      });
      if (key === 'name-desc' || key === 'price-desc') sorted.reverse();
      return sorted;
    });
    setOptionSortMenuOpen(false);
  };

  const handleOptionDefaultChange = (optionId: string, isDefault: boolean) => {
    setOptions(
      options.map(opt =>
        opt.id === optionId ? { ...opt, isDefaultSelected: isDefault } : opt
      )
    );
  };

  const handleSave = () => {
    // Validation
    if (!modifierName.trim()) {
      alert('Modifier name is required');
      return;
    }
    if (modifierMode === 'flat' && options.length === 0) {
      alert('At least one option is required');
      return;
    }
    if (modifierMode === 'nested' && nestedModifierIds.length === 0) {
      alert('At least one nested modifier is required');
      return;
    }

    // 1. Create the new modifier
    const newModifierId = getNextId('modifiers');
    const newModifier: Modifier = {
      id: newModifierId,
      modifierName: modifierName.trim(),
      posDisplayName:
        posDisplayMode === 'match_modifier'
          ? modifierName.trim()
          : posDisplayName.trim() || modifierName.trim(),
      minSelector,
      maxSelector,
      noMaxSelection,
      isOptional,
      modType:
        isOptional === 'Required' || isOptional === 'Select one' ? 'Required' :
        isOptional === 'Push Optional' ? 'Push Optional' :
        'Optional',
      onPrem,
      offPrem,
      // Default values for other required fields
      isNested: false,
      addNested: false,
      modifierOptionPriceType,
      canGuestSelectMoreModifiers,
      multiSelect,
      limitIndividualModifierSelection: modifierMode === 'flat' && canGuestSelectMoreModifiers && limitIndividual,
      prefix: prefix.trim(),
      pizzaSelection,
      price: 0,
      parentModifierId: 0,
      modifierIds: '',
      isSizeModifier,
      ...channelVisibility,
    };
    addModifier(newModifier);

    // 2. Create new options and link all options to modifier
    options.forEach((opt, index) => {
      let optionId: number;

      if (opt.type === 'existing') {
        optionId = opt.existingOptionId;
        // 3PO pricing lives on the option row, so an edit here applies to every
        // modifier that already uses the library option.
        const libraryOption = modifierOptions.find((o) => o.id === optionId);
        if (libraryOption && opt.threePoPricing !== libraryOption.threePoPricing) {
          updateModifierOption(optionId, { threePoPricing: opt.threePoPricing });
        }
      } else {
        // Create new option
        optionId = getNextId('modifierOptions');
        const newOption: ModifierOption = {
          id: optionId,
          optionName: opt.optionName,
          posDisplayName: opt.posDisplayName,
          parentModifierId: newModifierId,
          isStockAvailable: opt.isStockAvailable,
          isSizeModifier: opt.isSizeModifier,
          threePoPricing: opt.threePoPricing,
          ...defaultVisibility(),
        };
        addModifierOption(newOption);
      }

      // Link option to modifier
      addModifierModifierOption({
        modifierId: newModifierId,
        modifierOptionId: optionId,
        isDefaultSelected: opt.isDefaultSelected,
        maxLimit: opt.price,
        optionDisplayName: opt.posDisplayName.trim() || opt.optionName,
        sortOrder: index,
        maxQtyPerOption: opt.maxQtyPerOption,
      });
    });

    // 3. Set up nested modifiers (only in nested mode)
    if (modifierMode === 'nested' && nestedModifierIds.length > 0) {
      const modifierIdsStr = nestedModifierIds.join(',');
      updateModifier(newModifierId, {
        modifierIds: modifierIdsStr,
        addNested: true,
      });
      nestedModifierIds.forEach(childId => {
        updateModifier(childId, {
          parentModifierId: newModifierId,
          isNested: true,
        });
      });
    }

    // 4. Add modifier to the item
    addItemModifier({
      modifierId: newModifierId,
      itemId: itemId,
      sortOrder: itemModifiersCount,
    });

    // 5. Show save notification
    setShowSaveNotification(true);
    setTimeout(() => {
      setShowSaveNotification(false);
      // Close and reset after notification
      setIsCreatingModifier(false);
      resetForm();
    }, 2000);
  };

  const resetChildForm = () => {
    setIsCreatingChild(false);
    setChildName('');
    setChildOptions([{ id: `co-${Date.now()}`, name: '', price: 0 }]);
  };

  const handleSaveChild = () => {
    const name = childName.trim();
    // POS importer requires option names ≥ 2 chars — keep only those.
    const validChildOptions = childOptions.filter(o => o.name.trim().length >= 2);
    const skipped = childOptions.filter(o => o.name.trim().length === 1).length;
    if (!name || validChildOptions.length === 0) return;
    if (skipped > 0) {
      toast.warning(`Skipped ${skipped} option name${skipped > 1 ? 's' : ''} shorter than 2 characters.`);
    }

    const newModId = getNextId('modifiers');
    addModifier({
      id: newModId,
      modifierName: name,
      posDisplayName: name,
      isNested: false,
      addNested: false,
      modifierOptionPriceType: 'Individual',
      isOptional: 'Select any',
      modType: 'Optional',
      canGuestSelectMoreModifiers: false,
      multiSelect: false,
      limitIndividualModifierSelection: false,
      minSelector: 0,
      maxSelector: 1,
      noMaxSelection: false,
      prefix: '',
      pizzaSelection: false,
      isSizeModifier: false,
      price: 0,
      parentModifierId: 0,
      offPrem: true,
      onPrem: true,
      modifierIds: '',
      ...defaultVisibility(),
    });

    validChildOptions
      .forEach((o, idx) => {
        const optId = getNextId('modifierOptions');
        addModifierOption({
          id: optId,
          optionName: o.name.trim(),
          posDisplayName: o.name.trim(),
          parentModifierId: newModId,
          isStockAvailable: true,
          isSizeModifier: false,
          ...defaultVisibility(),
        });
        addModifierModifierOption({
          modifierId: newModId,
          modifierOptionId: optId,
          isDefaultSelected: false,
          maxLimit: o.price,
          optionDisplayName: o.name.trim(),
          sortOrder: idx,
          maxQtyPerOption: 1,
        });
      });

    setNestedModifierIds(prev => [...prev, newModId]);
    resetChildForm();
  };

  const handleCancel = () => {
    setIsCreatingModifier(false);
    resetForm();
  };

  const resetForm = () => {
    setModifierName('');
    setPosDisplayName('');
    setPosDisplayMode('match_modifier');
    setPrefix('');
    setMinSelector(0);
    setMaxSelector(1);
    setNoMaxSelection(false);
    setIsOptional('Select any');
    setOnPrem(true);
    setOffPrem(true);
    setPizzaSelection(false);
    setIsSizeModifier(false);
    setModifierOptionPriceType('Individual');
    setMultiSelect(false);
    setCanGuestSelectMoreModifiers(false);
    setLimitIndividual(false);
    setOptions([]);
    setNestedModifierIds([]);
    setModifierMode('flat');
    setBulkCreateText('');
    setBulkFromLibraryOpen(false);
    setBulkLibrarySelection([]);
    setTouched({ modifierName: false, posDisplayName: false });
    resetChildForm();
  };

  // Optional / Push Optional modifiers cannot require a minimum selection (POS rule)
  const isOptionalType = isOptional === 'Select any' || isOptional === 'Push Optional';
  const modifierNameError = getModifierNameError(modifierName);
  const posNameError = posDisplayMode === 'custom_pos' ? getModifierPosNameError(posDisplayName) : null;
  const isValid =
    !modifierNameError && !posNameError &&
    (modifierMode === 'flat' ? options.length > 0 : nestedModifierIds.length > 0) &&
    (noMaxSelection || maxSelector >= minSelector);

  // Total number of choices a guest could pick from (flat options or nested
  // sub-modifiers).
  const availableOptionCount = modifierMode === 'flat' ? options.length : nestedModifierIds.length;

  // Parent (nested-container) modifiers: Max is capped by the number of
  // sub-modifiers the selection toggles allow.
  const isNestedMode = modifierMode === 'nested';
  const selectionCeiling = isNestedMode
    ? modifierSelectionCeiling({
        multiSelect,
        allowRepeat: canGuestSelectMoreModifiers,
        limitPerOption: false,
        optionCount: availableOptionCount,
        perOptionLimits: [],
      })
    : Infinity;
  const maxSelectorCeiling = isFinite(selectionCeiling) ? selectionCeiling : Infinity;

  useEffect(() => {
    if (!isNestedMode || noMaxSelection || !isFinite(selectionCeiling) || availableOptionCount === 0) return;
    setMaxSelector((v) => Math.min(v, selectionCeiling));
  }, [isNestedMode, selectionCeiling, availableOptionCount, noMaxSelection]);

  // Flat modifiers follow modifierSelectionRules (Multiple / Quantity /
  // Individual / No Max).
  const individualOn = canGuestSelectMoreModifiers && limitIndividual;
  const selectionBounds = isNestedMode
    ? null
    : getSelectionBounds(
        {
          multiSelect,
          canGuestSelectMoreModifiers,
          limitIndividualModifierSelection: individualOn,
          noMaxSelection,
        },
        {
          requirement: isOptionalType ? 'optional' : 'required',
          optionCount: options.length,
          optionLimits: options.map((o) => o.maxQtyPerOption),
        },
      );

  // Keep the flat form inside its bounds as toggles, Selection Type, options or
  // per-option limits change.
  useEffect(() => {
    if (!selectionBounds) return;
    if (!canGuestSelectMoreModifiers && limitIndividual) setLimitIndividual(false);
    if (!selectionBounds.noMaxAvailable && noMaxSelection) {
      setNoMaxSelection(false);
      return;
    }
    const max = resolveMax(maxSelector, noMaxSelection, selectionBounds);
    const min = resolveMin(minSelector, max, selectionBounds);
    if (max !== maxSelector) setMaxSelector(max);
    if (min !== minSelector) setMinSelector(min);
  });

  const minSelectorField = useClearableIntInput(minSelector, (parsed) => {
    if (selectionBounds) {
      setMinSelector(resolveMin(parsed, maxSelector, selectionBounds));
      return;
    }
    const isRequired = isOptional === 'Required' || isOptional === 'Select one';
    const floor = isRequired ? 1 : 0;
    setMinSelector(Math.max(floor, Math.min(parsed, noMaxSelection ? Infinity : maxSelector)));
  });
  const maxSelectorField = useClearableIntInput(maxSelector, (parsed) => {
    if (selectionBounds) {
      // Raising Max to Min keeps the Min ≤ Max ordering.
      setMaxSelector(resolveMax(Math.max(parsed, minSelector), false, selectionBounds));
      return;
    }
    // Max selection must be >= 1 — the POS drops a modifier exported with max 0.
    setMaxSelector(Math.min(maxSelectorCeiling, Math.max(parsed, minSelector, 1)));
  });

  const handleIndividualChange = (checked: boolean) => {
    // Every option needs a limit ≥ 1 while Individual is on.
    if (checked) {
      setOptions((opts) => opts.map((o) => (isValidIndividualLimit(o.maxQtyPerOption) ? o : { ...o, maxQtyPerOption: 1 })));
    }
    setLimitIndividual(checked);
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-3 sm:px-4 border-b border-panel-border flex-shrink-0">
        <h3 className="font-semibold text-sm sm:text-base">Create Modifier</h3>
        <button
          onClick={handleCancel}
          className="p-1.5 rounded-md hover:bg-muted transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-3 py-3 sm:px-4 sm:py-4 space-y-4 scrollbar-thin">
        {/* Required name — always visible */}
        <div className="space-y-1.5">
          <Label className="section-header">Modifier name *</Label>
          <input
            type="text"
            value={modifierName}
            onChange={(e) => setModifierName(e.target.value)}
            onBlur={() => {
              setModifierName((v) => v.trim());
              setTouched((t) => ({ ...t, modifierName: true }));
            }}
            className="input-field text-base sm:text-lg font-semibold w-full"
            placeholder="e.g., Toppings, Size, Add-ons"
            autoFocus
          />
          {touched.modifierName && modifierNameError && (
            <p className="text-[10px] text-destructive">{modifierNameError}</p>
          )}
        </div>

        {/* Flat vs nested — compact toggle buttons */}
        <div className="space-y-1.5">
          <Label className="section-header">Structure</Label>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setModifierMode('flat');
                setNestedModifierIds([]);
                resetChildForm();
              }}
              className={cn(
                'flex items-start gap-2 px-2 py-2 rounded-lg border text-left transition-colors',
                modifierMode === 'flat'
                  ? 'bg-primary/10 border-primary text-primary'
                  : 'border-border text-muted-foreground hover:bg-muted/50',
              )}
            >
              <List className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-semibold text-[11px] leading-tight">Flat options</div>
                <div className="text-[9px] font-normal opacity-80 leading-snug mt-0.5">
                  List of choices
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => {
                setModifierMode('nested');
                setOptions([]);
              }}
              className={cn(
                'flex items-start gap-2 px-2 py-2 rounded-lg border text-left transition-colors',
                modifierMode === 'nested'
                  ? 'bg-primary/10 border-primary text-primary'
                  : 'border-border text-muted-foreground hover:bg-muted/50',
              )}
            >
              <GitBranch className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-semibold text-[11px] leading-tight">Nested</div>
                <div className="text-[9px] font-normal opacity-80 leading-snug mt-0.5">
                  Sub-modifiers
                </div>
              </div>
            </button>
          </div>
        </div>

        {/* Options — flat mode only */}
        {modifierMode === 'flat' && <div className="space-y-2.5">
          {/* Header row: label + action buttons inline */}
          <div className="flex items-center justify-between gap-2">
            <Label className="section-header">Options ({options.length}) *</Label>
            <div className="flex items-center gap-1.5">
              {options.length > 1 && (
                <div className="relative" ref={optionSortMenuRef}>
                  <button
                    type="button"
                    onClick={() => setOptionSortMenuOpen((o) => !o)}
                    className="flex items-center justify-center w-7 h-7 rounded-md border border-border text-muted-foreground hover:bg-muted transition-colors"
                    title="Sort options"
                  >
                    <ArrowUpDown className="w-3.5 h-3.5" />
                  </button>
                  {optionSortMenuOpen && (
                    <div className="absolute z-20 right-0 top-full mt-1 w-40 rounded-md border border-border bg-background shadow-md py-1">
                      <button
                        type="button"
                        className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted/50 transition-colors"
                        onClick={() => handleSortOptions('name-asc')}
                      >
                        Name (A → Z)
                      </button>
                      <button
                        type="button"
                        className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted/50 transition-colors"
                        onClick={() => handleSortOptions('name-desc')}
                      >
                        Name (Z → A)
                      </button>
                      <button
                        type="button"
                        className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted/50 transition-colors"
                        onClick={() => handleSortOptions('price-asc')}
                      >
                        Price (Low → High)
                      </button>
                      <button
                        type="button"
                        className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted/50 transition-colors"
                        onClick={() => handleSortOptions('price-desc')}
                      >
                        Price (High → Low)
                      </button>
                    </div>
                  )}
                </div>
              )}
              {availableOptions.length > 0 && (
                <button
                  type="button"
                  onClick={() => setBulkFromLibraryOpen(true)}
                  className="text-xs px-2.5 py-1 rounded-md border border-border text-muted-foreground hover:bg-muted transition-colors"
                >
                  From library
                </button>
              )}
              <button type="button" className="btn-add" onClick={handleCreateNewOption}>
                <Plus className="w-3.5 h-3.5" />
                New
              </button>
            </div>
          </div>

          {/* Bulk create — compact, collapsible feel */}
          <div className="rounded-md border border-border/60 bg-muted/10">
            <div className="flex items-center justify-between px-2.5 py-1.5">
              <span className="text-[11px] text-muted-foreground font-medium">Bulk add names</span>
              {parseBulkOptionNames(bulkCreateText).length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-6 text-[11px] px-2"
                  onClick={handleBulkCreateFromLines}
                >
                  Add {parseBulkOptionNames(bulkCreateText).length}
                </Button>
              )}
            </div>
            <textarea
              value={bulkCreateText}
              onChange={(e) => setBulkCreateText(e.target.value)}
              rows={6}
              placeholder={'One per line, or comma / semicolon separated'}
              className="w-full rounded-b-md border-t border-border/60 bg-background px-2.5 py-1.5 text-sm min-h-[8rem] max-h-[40vh] resize-y focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </div>

          {options.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4 border border-dashed border-border rounded-lg">
              No options added yet. Add at least one option to continue.
            </p>
          ) : (
            <div className="space-y-2">
              {options.map((option, index) => (
                <div
                  key={option.id}
                  draggable
                  onDragStart={(e) => handleOptionDragStart(e, index)}
                  onDragOver={(e) => handleOptionDragOver(e, index)}
                  onDrop={(e) => handleOptionDrop(e, index)}
                  onDragEnd={handleOptionDragEnd}
                  className={cn(
                    "relative flex items-center gap-2 p-2.5 bg-muted/50 rounded-lg group transition-opacity",
                    dragIndex === index && "opacity-40",
                    dragOverIndex === index && dragIndex !== index && "ring-2 ring-primary ring-inset",
                  )}
                >
                  <GripVertical className="w-4 h-4 text-muted-foreground cursor-grab active:cursor-grabbing shrink-0" />
                  {option.type === 'new' && (
                    <span
                      className="absolute top-1 right-1 text-ok"
                      title="New option — will be created when you save"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span className="sr-only">New option</span>
                    </span>
                  )}
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={option.posDisplayName}
                        onChange={(e) =>
                          setOptions(opts => opts.map(o =>
                            o.id === option.id ? { ...o, posDisplayName: e.target.value } : o
                          ))
                        }
                        placeholder={option.optionName}
                        title={`Display name (default: ${option.optionName})`}
                        className="input-field text-xs h-7 flex-1 min-w-0"
                        aria-label={`Display name for ${option.optionName}`}
                      />
                      {selectionBounds?.individualActive && (
                        <div className="flex items-center gap-0.5 shrink-0">
                          <NumberStepperInput
                            inputMode="numeric"
                            value={option.maxQtyPerOption}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) =>
                              setOptions(opts => opts.map(o =>
                                o.id === option.id
                                  ? { ...o, maxQtyPerOption: Math.max(1, parseInt(e.target.value, 10) || 1) }
                                  : o
                              ))
                            }
                            onStep={(delta) =>
                              setOptions(opts => opts.map(o =>
                                o.id === option.id
                                  ? { ...o, maxQtyPerOption: Math.max(1, o.maxQtyPerOption + delta) }
                                  : o
                              ))
                            }
                            prefix={<span className="text-[10px] text-muted-foreground shrink-0">Qty</span>}
                            wrapperClassName="w-[4.75rem] h-7"
                            className="text-sm"
                            title="Max times a guest can select this option"
                            aria-label={`Max quantity for ${option.optionName}`}
                          />
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      {isNoCharge ? (
                        <span className="text-xs text-muted-foreground italic">Free</span>
                      ) : isGroup ? (
                        <span className="text-xs text-muted-foreground" title="Set by the group price above">
                          ${groupPrice.toFixed(2)} · group
                        </span>
                      ) : (
                        <PriceStepperInput
                          value={option.price}
                          onFocus={(e) => e.target.select()}
                          onCommit={(v) => handleOptionPriceChange(option.id, v)}
                          prefix={<span className="text-xs text-muted-foreground">$</span>}
                          wrapperClassName="w-20 h-7"
                          className="text-sm"
                          placeholder="0.00"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => setThreePoOptionDraftId(option.id)}
                        className={cn(
                          'text-[10px] font-semibold px-1.5 py-1 rounded border transition-colors',
                          hasThreePoOverride(option.threePoPricing)
                            ? 'border-warn-edge bg-warn-bg text-warn'
                            : 'border-border text-muted-foreground hover:bg-muted/60',
                        )}
                        title={
                          hasThreePoOverride(option.threePoPricing)
                            ? 'Third-party pricing — has overrides'
                            : 'Third-party pricing'
                        }
                        aria-label={`Third-party pricing for ${option.optionName}`}
                      >
                        3PO
                      </button>
                      <label className="flex items-center gap-1 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={option.isDefaultSelected}
                          onChange={(e) =>
                            handleOptionDefaultChange(option.id, e.target.checked)
                          }
                          className="rounded"
                        />
                        Default
                      </label>
                    </div>
                  </div>
                  <button
                    onClick={() => handleRemoveOption(option.id)}
                    className="p-1.5 text-muted-foreground hover:text-destructive transition-colors opacity-0 group-hover:opacity-100"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>}

        {/* Nested Modifiers — nested mode only */}
        {modifierMode === 'nested' && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <Label className="section-header flex items-center gap-1.5 shrink-0">
              <GitBranch className="w-3.5 h-3.5" />
              Nested Modifiers ({nestedModifierIds.length})
            </Label>
            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              {availableNestedModifiers.length > 0 && (
                <Select onValueChange={(val) => {
                  const id = parseInt(val);
                  if (!isNaN(id) && !nestedModifierIds.includes(id)) {
                    setNestedModifierIds([...nestedModifierIds, id]);
                  }
                }}>
                  <SelectTrigger className="w-[min(100%,11rem)] min-w-[8rem]">
                    <span className="text-xs flex items-center gap-1 truncate">
                      <Plus className="w-3 h-3 shrink-0" />
                      Add Existing
                    </span>
                  </SelectTrigger>
                  <SelectContent className="max-w-[min(100vw-2rem,26rem)]">
                    {availableNestedModifiers.map((mod) => (
                      <SelectItem key={mod.id} value={mod.id.toString()}>
                        <span className="line-clamp-2 text-left whitespace-normal">
                          {formatModifierForSelect(mod)}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {!isCreatingChild && (
                <button
                  type="button"
                  onClick={() => setIsCreatingChild(true)}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-border hover:bg-muted transition-colors whitespace-nowrap"
                >
                  <Plus className="w-3 h-3 shrink-0" />
                  New
                </button>
              )}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Sub-modifiers that follow this one when a guest makes a selection.
          </p>

          {/* Inline child modifier creation form */}
          {isCreatingChild && (
            <div className="border-l-2 border-primary/40 pl-3 space-y-2.5 py-1">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Child modifier name *</Label>
                <input
                  autoFocus
                  type="text"
                  value={childName}
                  onChange={e => setChildName(e.target.value)}
                  placeholder="e.g. Sauce, Crust"
                  className="input-field w-full text-sm"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Options</Label>
                <div className="space-y-1.5">
                  {childOptions.map((opt, i) => (
                    <div key={opt.id} className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={opt.name}
                        onChange={e => setChildOptions(prev =>
                          prev.map((o, j) => j === i ? { ...o, name: e.target.value } : o)
                        )}
                        placeholder="Option name"
                        className="input-field flex-1 text-sm"
                      />
                      {/* Inline-created child modifiers are always No Charge — no per-option pricing. */}
                      <button
                        type="button"
                        onClick={() => setChildOptions(prev => prev.filter((_, j) => j !== i))}
                        className="p-1 text-muted-foreground hover:text-destructive transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setChildOptions(prev => [
                    ...prev,
                    { id: `co-${Date.now()}`, name: '', price: 0 },
                  ])}
                  className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 mt-1 transition-colors"
                >
                  <Plus className="w-3 h-3" /> Add option
                </button>
              </div>
              <div className="flex gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={resetChildForm}
                  className="flex-1 px-3 py-1.5 text-xs rounded-md border border-border hover:bg-muted transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveChild}
                  disabled={!childName.trim() || childOptions.every(o => !o.name.trim())}
                  className="flex-1 px-3 py-1.5 text-xs rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  Create
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {nestedModifiersList.map((child) => (
              <div
                key={child.id}
                className="flex items-center gap-3 p-2.5 bg-muted/50 rounded-lg group"
              >
                <div className="flex-1 min-w-0">
                  <span className="text-sm font-medium">
                    {child.posDisplayName?.trim() && child.posDisplayName !== child.modifierName
                      ? child.posDisplayName
                      : child.modifierName}
                  </span>
                  {child.posDisplayName?.trim() && child.posDisplayName !== child.modifierName && (
                    <div className="text-[10px] text-muted-foreground mt-0.5 truncate">
                      {child.modifierName}
                    </div>
                  )}
                  <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                    <span>
                      {modifierModifierOptions.filter(mmo => mmo.modifierId === child.id).length} options
                    </span>
                  </div>
                </div>
                <button
                  onClick={() => setNestedModifierIds(nestedModifierIds.filter(id => id !== child.id))}
                  className="p-1.5 text-muted-foreground hover:text-destructive transition-colors opacity-0 group-hover:opacity-100"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
            {nestedModifiersList.length === 0 && !isCreatingChild && (
              <p className="text-sm text-muted-foreground text-center py-4 border border-dashed border-border rounded-lg">
                No nested modifiers added.
              </p>
            )}
          </div>
        </div>
        )}

        {/* Advanced settings — collapsed by default */}
        <Accordion
          type="multiple"
          defaultValue={[]}
          className="rounded-lg border border-border bg-muted/10 overflow-hidden"
        >
          <AccordionItem value="selection-rules" className="border-b border-border px-3">
            <AccordionTrigger className="py-2.5 hover:no-underline text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Selection rules
            </AccordionTrigger>
            <AccordionContent>
              <div className="space-y-2.5 pb-1">
                <div className="text-xs text-muted-foreground">
                  Min: {minSelector} / Max: {noMaxSelection ? '∞' : maxSelector}
                </div>
                {selectionBounds && !selectionBounds.limitsVisible ? (
                  <p className="text-xs text-muted-foreground">
                    Guest picks one option. Turn on multiple selections or repeats to set limits.
                  </p>
                ) : (
                <div className="space-y-1">
                  <div className="flex items-end gap-2 flex-wrap">
                    <div className="space-y-1 w-16 shrink-0">
                      <Label className="text-[10px] uppercase text-muted-foreground">Min</Label>
                      <NumberStepperInput
                        inputMode="numeric"
                        value={minSelectorField.value}
                        disabled={isOptionalType}
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => minSelectorField.onChange(e.target.value)}
                        onBlur={minSelectorField.onBlur}
                        onStep={minSelectorField.step}
                        wrapperClassName="w-full h-8"
                        className="text-sm"
                      />
                    </div>
                    <div className="space-y-1 w-16 shrink-0">
                      <Label className="text-[10px] uppercase text-muted-foreground">Max</Label>
                      <NumberStepperInput
                        inputMode="numeric"
                        value={maxSelectorField.value}
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => maxSelectorField.onChange(e.target.value)}
                        onBlur={maxSelectorField.onBlur}
                        onStep={maxSelectorField.step}
                        disabled={noMaxSelection}
                        wrapperClassName="w-full h-8"
                        className="text-sm"
                      />
                    </div>
                    <div className="flex items-center gap-1.5 pb-0.5 ml-auto">
                      <Label htmlFor="noMaxSelection" className="text-[10px] uppercase text-muted-foreground whitespace-nowrap">No max</Label>
                      <Switch id="noMaxSelection" checked={noMaxSelection} onCheckedChange={setNoMaxSelection} />
                    </div>
                  </div>
                  <p className="text-[9px] text-muted-foreground leading-tight">Combination limit</p>
                  {selectionBounds ? (
                    <p className="text-[9px] text-muted-foreground leading-tight">{describeMaxRange(selectionBounds)}</p>
                  ) : isFinite(selectionCeiling) && (
                    <p className="text-[9px] text-muted-foreground leading-tight">Max {selectionCeiling} selections</p>
                  )}
                </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="section-header text-xs">Selection type</Label>
                    <Select
                      value={isOptional}
                      onValueChange={setIsOptional}
                    >
                      <SelectTrigger className="w-full h-8 text-xs">
                        <SelectValue placeholder="Optional (select any)" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Select any">Optional (select any)</SelectItem>
                        <SelectItem value="Required">Required</SelectItem>
                        <SelectItem value="Push Optional">Push (optional, popup)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="section-header text-xs">Pricing</Label>
                    <Select
                      value={modifierOptionPriceType}
                      onValueChange={setModifierOptionPriceType}
                    >
                      <SelectTrigger className="w-full h-8 text-xs">
                        <SelectValue placeholder="No charge" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="NoCharge">No charge</SelectItem>
                        <SelectItem value="Individual">Individual pricing</SelectItem>
                        <SelectItem value="Group">Group pricing</SelectItem>
                      </SelectContent>
                    </Select>
                    {isGroup && (
                      <div className="flex items-center gap-2 pt-1">
                        <span className="text-xs text-muted-foreground whitespace-nowrap">All options</span>
                        <PriceStepperInput
                          value={groupPrice}
                          onFocus={(e) => e.target.select()}
                          onCommit={setGroupPrice}
                          prefix={<span className="text-xs text-muted-foreground">$</span>}
                          wrapperClassName="w-20 h-7"
                          className="text-sm"
                          placeholder="0.00"
                          aria-label="Group price applied to all options"
                        />
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <Label
                    htmlFor="multiSelect"
                    title="Guest can pick more than one option"
                    className="text-xs font-normal cursor-pointer"
                  >
                    Allow multiple selections
                  </Label>
                  <Switch id="multiSelect" checked={multiSelect} onCheckedChange={setMultiSelect} />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <Label
                    htmlFor="canGuestSelectMoreModifiers"
                    title="Guest can pick the same option more than once"
                    className="text-xs font-normal cursor-pointer"
                  >
                    Allow same option more than once
                  </Label>
                  <Switch id="canGuestSelectMoreModifiers" checked={canGuestSelectMoreModifiers} onCheckedChange={setCanGuestSelectMoreModifiers} />
                </div>
                {!isNestedMode && (
                  <div className="flex items-center justify-between gap-2">
                    <Label
                      htmlFor="limitIndividualModifierSelection"
                      title={canGuestSelectMoreModifiers
                        ? 'Set how many times each option can be picked'
                        : 'Needs “Allow same option more than once”'}
                      className={cn('text-xs font-normal cursor-pointer', !canGuestSelectMoreModifiers && 'opacity-60')}
                    >
                      Limit each option
                    </Label>
                    <Switch
                      id="limitIndividualModifierSelection"
                      checked={individualOn}
                      disabled={!canGuestSelectMoreModifiers}
                      onCheckedChange={handleIndividualChange}
                    />
                  </div>
                )}
              </div>
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="channels-product" className="border-b border-border px-3">
            <AccordionTrigger className="py-2.5 hover:no-underline text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Channels & product
            </AccordionTrigger>
            <AccordionContent>
              <div className="space-y-3 pb-1">
                <div className="space-y-1.5">
                  {Object.entries(getChannelsByGroup()).map(([group, channels]) => {
                    const isOpen = openChannelGroup === group;
                    const active = channels.filter(c => channelVisibility[c.key as VisibilityChannelKey]);
                    const triggerLabel =
                      active.length === 0 ? 'None' :
                      active.length === channels.length ? 'All' :
                      active.map(c => c.label).join(', ');
                    return (
                      <div key={group}>
                        <button
                          type="button"
                          onClick={() => setOpenChannelGroup(isOpen ? null : group)}
                          className={cn(
                            'w-full flex items-center justify-between px-3 py-2 rounded-md border text-xs transition-colors',
                            isOpen ? 'border-primary/40 bg-primary/5' : 'border-border bg-muted/30 hover:bg-muted/50',
                          )}
                        >
                          <span className="font-medium text-foreground">{group}</span>
                          <span className="flex items-center gap-1.5 text-muted-foreground">
                            <span className={cn(active.length > 0 && active.length < channels.length && 'text-primary')}>
                              {triggerLabel}
                            </span>
                            <ChevronDown className={cn('w-3.5 h-3.5 transition-transform', isOpen && 'rotate-180')} />
                          </span>
                        </button>
                        {isOpen && (
                          <div className="mt-0.5 rounded-md border border-border divide-y divide-border overflow-hidden">
                            {channels.map(({ key, label }) => {
                              const checked = channelVisibility[key as VisibilityChannelKey];
                              return (
                                <label key={key} className="flex items-center justify-between px-3 py-2 cursor-pointer hover:bg-muted/40 transition-colors">
                                  <span className={cn('text-xs', checked ? 'text-foreground' : 'text-muted-foreground')}>{label}</span>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => setChannelVisibility(v => toggleVisibilityChannel(v, key as VisibilityChannelKey))}
                                    className="accent-primary cursor-pointer"
                                  />
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <Label htmlFor="pizzaSelection" className="text-sm">Pizza selection</Label>
                    <p className="text-[10px] text-muted-foreground">Left / right / whole</p>
                  </div>
                  <Switch
                    id="pizzaSelection"
                    checked={pizzaSelection}
                    onCheckedChange={setPizzaSelection}
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <Label htmlFor="isSizeModifier" className="text-sm">Size modifier</Label>
                    <p className="text-[10px] text-muted-foreground">e.g. 10&quot;, 14&quot;, 20&quot;</p>
                  </div>
                  <Switch
                    id="isSizeModifier"
                    checked={isSizeModifier}
                    onCheckedChange={setIsSizeModifier}
                  />
                </div>
              </div>
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="pos-labels" className="px-3">
            <AccordionTrigger className="py-2.5 hover:no-underline text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              POS & ticket labels
            </AccordionTrigger>
            <AccordionContent>
              <div className="space-y-3 pb-1">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">POS display name</Label>
                  <Select
                    value={posDisplayMode}
                    onValueChange={(v: 'match_modifier' | 'custom_pos') => {
                      setPosDisplayMode(v);
                      if (v === 'match_modifier') {
                        setPosDisplayName(modifierName);
                      } else {
                        setPosDisplayName((prev) => (prev.trim() ? prev : modifierName));
                      }
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="match_modifier">Same as modifier name</SelectItem>
                      <SelectItem value="custom_pos">Custom POS name</SelectItem>
                    </SelectContent>
                  </Select>
                  {posDisplayMode === 'custom_pos' && (
                    <>
                      <input
                        type="text"
                        value={posDisplayName}
                        onChange={(e) => setPosDisplayName(e.target.value)}
                        onBlur={() => {
                          setPosDisplayName((v) => v.trim());
                          setTouched((t) => ({ ...t, posDisplayName: true }));
                        }}
                        className="input-field w-full text-sm"
                        placeholder="Guest-facing POS label"
                      />
                      {touched.posDisplayName && posNameError && (
                        <p className="text-[10px] text-destructive">{posNameError}</p>
                      )}
                    </>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="modPrefix" className="text-xs text-muted-foreground">
                    Ticket / KDS prefix (optional)
                  </Label>
                  <input
                    id="modPrefix"
                    type="text"
                    value={prefix}
                    onChange={(e) => setPrefix(e.target.value)}
                    className="input-field w-full text-sm"
                    placeholder="e.g. TOP, SIDE"
                  />
                </div>
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </div>

      {/* Footer */}
      <div className="px-3 py-3 sm:p-4 border-t border-border bg-panel-bg flex gap-2 flex-shrink-0">
        <button
          onClick={handleCancel}
          className="flex-1 flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-md border border-border hover:bg-muted transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleSave}
          disabled={!isValid}
          className={cn(
            "flex-1 flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-md transition-colors",
            isValid
              ? "bg-primary text-primary-foreground hover:bg-primary/90"
              : "bg-muted text-muted-foreground cursor-not-allowed"
          )}
        >
          <Save className="w-4 h-4" />
          Save & Add to Item
        </button>
      </div>

      {/* Save Confirmation Notification */}
      {showSaveNotification && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 animate-fade-in">
          <div className="flex items-center gap-2 px-4 py-3 bg-ok text-white rounded-lg shadow-lg animate-slide-up">
            <Check className="w-5 h-5" />
            <span className="font-medium">Modifier saved and added to item</span>
          </div>
        </div>
      )}

      <Dialog open={bulkFromLibraryOpen} onOpenChange={setBulkFromLibraryOpen}>
        <DialogContent className="max-w-md max-h-[90vh] flex flex-col gap-3">
          <DialogHeader>
            <DialogTitle>Add options from library</DialogTitle>
            <DialogDescription>
              Select one or more library options not already in this list. They attach when you save the modifier.
            </DialogDescription>
          </DialogHeader>
          <div className="relative shrink-0">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              placeholder="Search library options…"
              value={bulkLibrarySearch}
              onChange={(e) => setBulkLibrarySearch(e.target.value)}
              className="w-full pl-8 pr-8 py-1.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring"
            />
            {bulkLibrarySearch ? (
              <button
                type="button"
                onClick={() => setBulkLibrarySearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                aria-label="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setBulkLibrarySelection((prev) => [
                  ...new Set([...prev, ...libraryDialogFilteredOptions.map((o) => o.id)]),
                ])
              }
              disabled={libraryDialogFilteredOptions.length === 0}
            >
              Select all{bulkLibrarySearch.trim() ? ' shown' : ''}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setBulkLibrarySelection([])}>
              Clear
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border p-2 space-y-1 max-h-[min(45vh,320px)]">
            {availableOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No options left to add from the library.</p>
            ) : libraryDialogFilteredOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">
                {`No options match "${bulkLibrarySearch.trim()}"`}
              </p>
            ) : (
              libraryDialogFilteredOptions.map((option) => (
                <label
                  key={option.id}
                  className="flex items-start gap-2 text-sm cursor-pointer rounded-md p-1.5 hover:bg-muted/60"
                >
                  <Checkbox
                    checked={bulkLibrarySelection.includes(option.id)}
                    onCheckedChange={(checked) => {
                      setBulkLibrarySelection((prev) =>
                        checked === true
                          ? prev.includes(option.id)
                            ? prev
                            : [...prev, option.id]
                          : prev.filter((id) => id !== option.id),
                      );
                    }}
                    className="mt-0.5"
                  />
                  <span className="min-w-0 flex-1 leading-tight">{formatModifierOptionForSelect(option)}</span>
                  {/* Price disambiguates same-named clones (see buildForkName). */}
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    ${resolveOptionPrice(option, modifierModifierOptions).toFixed(2)}
                  </span>
                </label>
              ))
            )}
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setBulkFromLibraryOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleBulkAddExistingFromLibrary}
              disabled={bulkLibrarySelection.length === 0}
            >
              Add{bulkLibrarySelection.length ? ` (${bulkLibrarySelection.length})` : ''}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {threePoOptionDraftId !== null && (() => {
        const draftOption = options.find((o) => o.id === threePoOptionDraftId);
        if (!draftOption) return null;
        return (
          <OptionThreePoPricingDialog
            isOpen
            onClose={() => setThreePoOptionDraftId(null)}
            optionName={draftOption.optionName}
            basePrice={isNoCharge ? 0 : draftOption.price}
            pricing={draftOption.threePoPricing}
            onSave={(pricing) =>
              setOptions((opts) =>
                opts.map((o) => (o.id === draftOption.id ? { ...o, threePoPricing: pricing } : o)),
              )
            }
          />
        );
      })()}
    </div>
  );
}

// Export the handler for CreateOptionPanel
export { CreateModifierPanel as default };
