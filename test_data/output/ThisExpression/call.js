function greet(greeting, punctuation) {
    return greeting + " " + this.name + punctuation;
}

var person = {
    name: "Alice"
};

greet.call(person, "Hello", "!"), "Hello Alice!";
