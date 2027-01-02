// slop-guard's languages, groups and rules. A copy of `poise.py slop --catalog`: a test fails when they differ.
export default [
 {
  "id": "python",
  "name": "Python",
  "extensions": [
   ".py"
  ],
  "groups": [
   {
    "id": "evidence",
    "about": "Untyped inputs and returns, unchecked casts, swallowed exceptions.",
    "rules": [
     {
      "name": "no-any-parameters",
      "about": "Disallow `Any` function parameters except `cause`; parse untrusted input at its I/O boundary instead."
     },
     {
      "name": "no-any-returns",
      "about": "Disallow return annotations that contain `Any`; name what the function produces."
     },
     {
      "name": "no-any-type-aliases",
      "about": "Disallow type aliases whose definition is `Any`; a new name adds no evidence."
     },
     {
      "name": "no-chained-casts",
      "about": "Disallow `cast(A, cast(B, value))`; a second cast fabricates evidence."
     },
     {
      "name": "no-conditional-empty-dict-spread",
      "about": "Disallow `{**(payload if cond else {})}`; declare the optional field explicitly."
     },
     {
      "name": "no-dynamic-attribute-access",
      "about": "Disallow `getattr`, `setattr`, `hasattr`, and `delattr` with a literal name; use the attribute directly or parse the object first."
     },
     {
      "name": "no-forbidden-terms-in-symbol-names",
      "about": "Disallow placeholder words such as `shape` in declared symbol names; the `terms` option sets the list."
     },
     {
      "name": "no-known-value-widening",
      "about": "Disallow annotations that widen a known literal to `Any`, `object`, or an open mapping."
     },
     {
      "name": "no-module-mocking",
      "about": "Disallow `mock.patch`, `mocker.patch`, and `monkeypatch.setattr` module patching; inject the dependency instead."
     },
     {
      "name": "no-object-parameters",
      "about": "Disallow `object` function parameters; accept the type the function actually needs."
     },
     {
      "name": "no-runtime-isinstance",
      "about": "Disallow ad hoc `isinstance` narrowing; parse values at the boundary and keep the parsed type. `type(...)` comparisons are covered by no-type-comparison."
     },
     {
      "name": "no-silent-exception-swallow",
      "about": "Disallow handlers that discard the exception; handle the failure or let it travel. Bare `except` clauses are covered by no-bare-except."
     },
     {
      "name": "no-unsafe-dictionary-type",
      "about": "Disallow mapping types whose value is `Any`, `object`, or an unparameterised container."
     },
     {
      "name": "no-widen-then-cast",
      "about": "Disallow assigning a known value to `Any` or `object` and casting it back afterwards."
     },
     {
      "name": "require-safety-comment-for-cast",
      "about": "Require a `# SAFETY:` comment above every `typing.cast` call."
     }
    ]
   },
   {
    "id": "correctness",
    "about": "Code that misbehaves at runtime: bare except, mutable defaults, shadowed builtins.",
    "rules": [
     {
      "name": "no-bad-super-arguments",
      "about": "Disallow `super(self, Class)` and any `super()` whose first argument is not the enclosing class."
     },
     {
      "name": "no-bare-except",
      "about": "Disallow bare `except:`, which also catches `KeyboardInterrupt` and `SystemExit`."
     },
     {
      "name": "no-builtin-shadowing",
      "about": "Disallow binding a name that shadows a builtin such as `list`, `id`, or `type`."
     },
     {
      "name": "no-java-style-accessors",
      "about": "Disallow `get_x`/`set_x` methods that only move a single attribute."
     },
     {
      "name": "no-lambda-assignment",
      "about": "Disallow assigning a lambda to a name; use `def` so the function has a real name."
     },
     {
      "name": "no-loop-else-without-break",
      "about": "Disallow `else` on a loop whose body contains no `break`."
     },
     {
      "name": "no-method-without-receiver-use",
      "about": "Disallow methods that never read `self` or `cls`; mark them `@staticmethod`."
     },
     {
      "name": "no-mixed-indentation",
      "about": "Disallow indentation that mixes tabs and spaces within one file."
     },
     {
      "name": "no-mutable-default-argument",
      "about": "Disallow mutable default argument values, which persist between calls."
     },
     {
      "name": "no-protected-member-access",
      "about": "Disallow reading `owner._member` from outside the owning class."
     },
     {
      "name": "no-return-value-in-init",
      "about": "Disallow returning a value from `__init__`, which raises `TypeError`."
     },
     {
      "name": "no-tab-indentation",
      "about": "Disallow tabs in indentation; PEP 8 indents with four spaces."
     },
     {
      "name": "no-unreachable-except-clause",
      "about": "Disallow an `except` clause that an earlier, broader clause already catches."
     },
     {
      "name": "prefer-defaultdict",
      "about": "Prefer `collections.defaultdict` to `if key not in mapping` before updating that key in place."
     },
     {
      "name": "prefer-dict-get",
      "about": "Prefer `mapping.get(key, default)` to branching on whether the key is present."
     },
     {
      "name": "prefer-explicit-unpacking",
      "about": "Prefer `first, second = values` to a run of index-by-index assignments."
     },
     {
      "name": "prefer-loop-else",
      "about": "Prefer a loop `else` clause to a boolean flag that records whether the loop broke."
     },
     {
      "name": "prefer-setdefault",
      "about": "Prefer `mapping.setdefault(key, default)` to `if key not in mapping` before assigning that key."
     },
     {
      "name": "require-exit-signature",
      "about": "Require `__exit__` to take `self` plus the exception type, value, and traceback."
     },
     {
      "name": "require-method-self",
      "about": "Require a method to declare `self` or `cls`, or to be marked `@staticmethod`."
     }
    ]
   },
   {
    "id": "maintainability",
    "about": "global, wildcard imports, single-letter names.",
    "rules": [
     {
      "name": "no-computed-attribute-names",
      "about": "Disallow creating attribute or variable names at runtime with `setattr` or by writing into `globals()`."
     },
     {
      "name": "no-global-statement",
      "about": "Disallow `global`; pass state in and return it instead of rebinding a module name."
     },
     {
      "name": "no-mixed-return-types",
      "about": "Disallow returning a value on one path and `None` on another; raise instead of handing back a placeholder."
     },
     {
      "name": "no-single-letter-names",
      "about": "Disallow single-letter names, which cannot be searched for and say nothing. The `allow` option lists exceptions."
     },
     {
      "name": "no-wildcard-imports",
      "about": "Disallow `from module import *`, which hides where each name comes from."
     },
     {
      "name": "require-with-for-open",
      "about": "Require `open()` to be used in a `with` statement so the file always closes."
     }
    ]
   },
   {
    "id": "readability",
    "about": "Comparisons to None and True, loops that should be comprehensions.",
    "rules": [
     {
      "name": "no-camel-case-functions",
      "about": "Disallow camelCase function names; PEP 8 names functions with lowercase words."
     },
     {
      "name": "no-comparison-to-bool",
      "about": "Disallow `== True` and `== False`; test the value itself. `is True` is left alone, since it is the only way to tell `True` from `1`."
     },
     {
      "name": "no-comparison-to-none",
      "about": "Disallow `== None` and `!= None`; `None` is a singleton, so compare with `is`."
     },
     {
      "name": "no-identity-comparison-to-literal",
      "about": "Disallow `is` against a number, string, or container literal; use `==`."
     },
     {
      "name": "no-type-comparison",
      "about": "Disallow `type(a) == type(b)`; it ignores subclasses and reads as a value test."
     },
     {
      "name": "no-type-in-name",
      "about": "Disallow names such as `count_int` that state a type the value may not have."
     },
     {
      "name": "prefer-comprehension-over-map-filter",
      "about": "Disallow `map` and `filter` with a lambda; a comprehension reads in one direction."
     },
     {
      "name": "prefer-dict-comprehension",
      "about": "Prefer `{key: value for ...}` to `dict((key, value) for ...)`."
     },
     {
      "name": "prefer-dict-items",
      "about": "Prefer `for key, value in mapping.items()` to looking the key up in the body."
     },
     {
      "name": "prefer-eafp-for-files",
      "about": "Prefer handling `OSError` to checking `os.path.exists` before touching a file."
     },
     {
      "name": "prefer-enumerate",
      "about": "Prefer `for index, item in enumerate(items)` to `for index in range(len(items))`."
     },
     {
      "name": "prefer-format-mapping",
      "about": "Prefer `\"{key}\".format(**mapping)` to passing `mapping[\"key\"]` several times."
     },
     {
      "name": "prefer-named-tuple",
      "about": "Prefer a `NamedTuple` or dataclass to returning three or more values in a bare tuple."
     },
     {
      "name": "prefer-tuple-swap",
      "about": "Prefer `first, second = second, new_value` to shuffling through a temporary."
     },
     {
      "name": "prefer-zip",
      "about": "Prefer `for left, right in zip(a, b)` to indexing both sequences by a counter."
     }
    ]
   },
   {
    "id": "security",
    "about": "Calls to exec.",
    "rules": [
     {
      "name": "no-exec",
      "about": "Disallow `exec`, which runs text as code and hides what the program does."
     }
    ]
   },
   {
    "id": "performance",
    "about": "Membership tests against a list or tuple.",
    "rules": [
     {
      "name": "prefer-set-membership",
      "about": "Prefer `value in {...}` to `value in [...]`; a list membership test is linear."
     }
    ]
   },
   {
    "id": "smells",
    "about": "Long methods and parameter lists, large classes, duplicate code.",
    "rules": [
     {
      "name": "no-commented-out-code",
      "about": "Disallow commented-out code; the history already keeps it."
     },
     {
      "name": "no-data-class",
      "about": "Disallow a class whose methods only store and return its own fields, unless it is declared as a data container."
     },
     {
      "name": "no-data-clumps",
      "about": "Disallow the same group of `min_group` parameter names, 3 by default, appearing in more than one function in a module."
     },
     {
      "name": "no-duplicate-code",
      "about": "Disallow two functions in a module with identical bodies of `min_statements` statements or more, 3 by default."
     },
     {
      "name": "no-feature-envy",
      "about": "Disallow a method that reads one other object's members `min_accesses` times or more, 5 by default, and at least twice as often as its own."
     },
     {
      "name": "no-large-class",
      "about": "Disallow classes with more than `max_methods` methods or `max_attributes` attributes, 10 of each by default."
     },
     {
      "name": "no-lazy-class",
      "about": "Disallow a class with no state and at most one method; a function says the same thing."
     },
     {
      "name": "no-long-method",
      "about": "Disallow functions longer than `max_statements` statements, 20 by default."
     },
     {
      "name": "no-long-parameter-list",
      "about": "Disallow more than `max_parameters` parameters, 4 by default, excluding `self`."
     },
     {
      "name": "no-message-chains",
      "about": "Disallow chains of more than `max_links` attribute or call hops, 3 by default. A chain rooted at `self` counts too, because it still walks the objects after the first hop."
     },
     {
      "name": "no-middle-man",
      "about": "Disallow a class whose methods all forward to one of its own fields; `min_methods` sets how many it takes, 2 by default."
     },
     {
      "name": "no-primitive-obsession",
      "about": "Disallow more than `max_same_type` parameters of the same primitive type, 2 by default; give the domain concept a type."
     },
     {
      "name": "no-refused-bequest",
      "about": "Disallow overriding an inherited method with `raise NotImplementedError`."
     },
     {
      "name": "no-temporary-field",
      "about": "Disallow `self` attributes first assigned outside `__init__`."
     },
     {
      "name": "no-type-code-switch",
      "about": "Disallow an if/elif chain or `match` with `min_branches` or more branches, 3 by default, testing one value against literals."
     },
     {
      "name": "no-unreachable-code",
      "about": "Disallow statements after `return`, `raise`, `break`, or `continue` in the same block."
     },
     {
      "name": "no-unused-parameter",
      "about": "Disallow parameters the body never reads; a name prefixed with an underscore is exempt."
     }
    ]
   }
  ]
 },
 {
  "id": "typescript",
  "name": "TypeScript and JavaScript",
  "extensions": [
   ".cjs",
   ".cts",
   ".js",
   ".jsx",
   ".mjs",
   ".mts",
   ".ts",
   ".tsx"
  ],
  "groups": [
   {
    "id": "evidence",
    "about": "Untyped inputs and returns, unchecked casts, swallowed exceptions.",
    "rules": [
     {
      "name": "no-chained-type-assertions",
      "about": "Disallow chained TypeScript as and angle-bracket assertions, including parenthesized chains."
     },
     {
      "name": "no-conditional-empty-object-spread",
      "about": "Disallow object spreads that conditionally spread an empty object to omit fields."
     },
     {
      "name": "no-known-value-widening",
      "about": "Disallow syntactically established values from flowing into explicitly broad or anonymous target types that discard useful evidence."
     },
     {
      "name": "no-module-mocking",
      "about": "Disallow Vitest and Jest module mocking; tests must replace dependencies through real interfaces."
     },
     {
      "name": "no-object-parameters",
      "about": "Disallow object function parameters; inputs must use an owner-provided type and be parsed at their boundary."
     },
     {
      "name": "no-reflect-apply",
      "about": "Disallow Reflect.apply; call typed functions directly or model dynamic dispatch behind an interface."
     },
     {
      "name": "no-reflect-get",
      "about": "Disallow Reflect.get; use typed property access or parse dynamic input into a domain type."
     },
     {
      "name": "no-runtime-typeof",
      "about": "Disallow runtime typeof checks; external values must be decoded into meaningful types at their I/O boundary."
     },
     {
      "name": "no-unsafe-dictionary-type",
      "about": "Disallow object-dictionary contracts whose direct value type is unknown, any, object, {}, or a union/alias containing one of those escape hatches."
     },
     {
      "name": "no-shape-in-symbol-names",
      "about": "Disallow the case-insensitive substring \"shape\" in JavaScript, TypeScript, private, and JSX symbol names."
     },
     {
      "name": "no-unknown-parameters",
      "about": "Disallow explicitly unknown function parameters except `cause`; decode unknown input at its I/O boundary instead."
     },
     {
      "name": "no-unknown-returns",
      "about": "Disallow functions whose explicit return contract is unknown or Promise<unknown>."
     },
     {
      "name": "no-unknown-type-aliases",
      "about": "Disallow type aliases whose resolved type is unknown; unknown must remain visible at an allowed boundary."
     },
     {
      "name": "no-widen-then-assert",
      "about": "Disallow local const flows that explicitly widen a known value before asserting the widened binding to a narrower type."
     },
     {
      "name": "require-safety-comment-for-type-assertion",
      "about": "Require a nearby SAFETY comment for every TypeScript type assertion except const assertions."
     }
    ]
   },
   {
    "id": "smells",
    "about": "Long methods and parameter lists, large classes, duplicate code.",
    "rules": [
     {
      "name": "no-commented-out-code",
      "about": "Disallow commented-out code; version control already remembers what was deleted."
     },
     {
      "name": "no-data-class",
      "about": "Disallow a class whose methods only store and return its own fields; the decisions about that data live elsewhere."
     },
     {
      "name": "no-data-clumps",
      "about": "Disallow the same group of `min_group` parameter names appearing in more than one function; values that travel together belong to one type."
     },
     {
      "name": "no-duplicate-code",
      "about": "Disallow two functions in a file with identical bodies of `min_statements` statements or more."
     },
     {
      "name": "no-feature-envy",
      "about": "Disallow a method that reads one parameter's members `min_accesses` times or more and at least twice as often as its own object's."
     },
     {
      "name": "no-inappropriate-intimacy",
      "about": "Disallow reading another object's underscore-prefixed members; `#private` fields are left to the language, which already limits them to the declaring class."
     },
     {
      "name": "no-large-class",
      "about": "Disallow classes with more than `max_methods` methods or `max_fields` fields; a class this wide has more than one reason to change."
     },
     {
      "name": "no-lazy-class",
      "about": "Disallow a class with no fields and at most one method; a function says the same thing with less ceremony."
     },
     {
      "name": "no-long-method",
      "about": "Disallow functions longer than `max_statements` statements; long functions hide the steps they are made of."
     },
     {
      "name": "no-long-parameter-list",
      "about": "Disallow more than `max_parameters` parameters; values that travel together belong in one object."
     },
     {
      "name": "no-message-chains",
      "about": "Disallow chains of more than `max_links` property or call hops. A chain rooted at `this` counts too, because it still walks the objects after the first hop."
     },
     {
      "name": "no-middle-man",
      "about": "Disallow a class whose methods all forward to one of its own fields; the class adds a hop and nothing else."
     },
     {
      "name": "no-primitive-obsession",
      "about": "Disallow more than `max_same_type` parameters of the same primitive type; give the domain concept a type of its own."
     },
     {
      "name": "no-refused-bequest",
      "about": "Disallow overriding an inherited method with a bare `throw`; a subclass that refuses its base class is not that base class."
     },
     {
      "name": "no-temporary-field",
      "about": "Disallow `this` fields first assigned outside the constructor and never declared on the class."
     },
     {
      "name": "no-type-code-switch",
      "about": "Disallow a `switch` or `if`/`else if` chain of `min_branches` or more branches testing one value against literals."
     },
     {
      "name": "no-unreachable-code",
      "about": "Disallow statements after `return`, `throw`, `break`, or `continue` in the same block."
     },
     {
      "name": "no-unused-parameter",
      "about": "Disallow parameters the body never reads; a name prefixed with an underscore is exempt."
     }
    ]
   },
   {
    "id": "effect",
    "about": "Effect service constructors imported directly. Only for projects that use Effect.",
    "rules": [
     {
      "name": "no-service-constructor-imports",
      "about": "Disallow project-local make<CapabilityName> imports outside test and spec files."
     }
    ]
   }
  ]
 }
];
