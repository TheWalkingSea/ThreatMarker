function foo(prepend) {
    return prepend + " " + this.name;
}

var thisVal = {
    name: "foo"
};

foo.apply(thisVal, ["Hello"]), "Hello foo";