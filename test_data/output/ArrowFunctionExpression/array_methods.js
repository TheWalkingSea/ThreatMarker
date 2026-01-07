var numbers = [1, 2, 3, 4, 5];
var doubled = [];
{
  var i = 0;
  {
    var transform = x => x * 2;
    doubled[0] = (transform(1), 2);
    i++;
  }
  {
    var transform = x => x * 2;
    doubled[1] = (transform(2), 4);
    i++;
  }
  {
    var transform = x => x * 2;
    doubled[2] = (transform(3), 6);
    i++;
  }
  {
    var transform = x => x * 2;
    doubled[3] = (transform(4), 8);
    i++;
  }
  {
    var transform = x => x * 2;
    doubled[4] = (transform(5), 10);
    i++;
  }
}
2;
4;
6;
var evens = [];
var evenCount = 0;
{
  var j = 0;
  {
    var isEven = n => n % 2 === 0;
    j++;
  }
  {
    var isEven = n => n % 2 === 0;
    {
      evens[0] = 2;
      evenCount = 1;
    }
    j++;
  }
  {
    var isEven = n => n % 2 === 0;
    j++;
  }
  {
    var isEven = n => n % 2 === 0;
    {
      evens[1] = 4;
      evenCount = 2;
    }
    j++;
  }
  {
    var isEven = n => n % 2 === 0;
    j++;
  }
}
2;
4;
